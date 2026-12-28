import contextlib
import http.client
import io
import json
import os
import sys
import unittest
from unittest import mock
from urllib.parse import urlsplit

from benchmarks import bench


class MockUpstreamTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = bench.MockUpstreamServer()
        cls.server.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.close()

    def _connection(self):
        parsed = urlsplit(self.server.url)
        return http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=5)

    def test_non_streaming_response_is_json_echo_with_content_length(self):
        request = {
            "model": "mock-model",
            "messages": [{"role": "user", "content": "hello"}],
            "stream": False,
        }
        body = json.dumps(request).encode("utf-8")
        connection = self._connection()
        try:
            connection.request(
                "POST",
                "/v1/chat/completions",
                body=body,
                headers={"Content-Type": "application/json"},
            )
            response = connection.getresponse()
            raw = response.read()
            self.assertEqual(response.status, 200)
            self.assertEqual(int(response.getheader("Content-Length")), len(raw))
            payload = json.loads(raw)
            self.assertEqual(payload["echo"], request)
            self.assertEqual(payload["choices"][0]["message"]["content"], "echo: hello")
        finally:
            connection.close()

    def test_streaming_response_uses_chunked_sse_and_done_frame(self):
        request = {
            "model": "mock-model",
            "messages": [{"role": "user", "content": "hello"}],
            "stream": True,
        }
        connection = self._connection()
        try:
            connection.request(
                "POST",
                "/v1/chat/completions",
                body=json.dumps(request).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            response = connection.getresponse()
            raw = response.read()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("Transfer-Encoding"), "chunked")
            self.assertTrue(response.getheader("Content-Type").startswith("text/event-stream"))
            text = raw.decode("utf-8")
            self.assertIn("data: ", text)
            self.assertIn("data: [DONE]", text)
            parser = bench.SSEParser()
            events = parser.feed(text)
            events.extend(parser.finish())
            self.assertIn("[DONE]", events)
            self.assertGreaterEqual(len(events), 5)
        finally:
            connection.close()

    def test_live_cli_accepts_a_v1_base_url(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            return_code = bench.main(
                [
                    "--target-url",
                    self.server.url + "/v1",
                    "--model",
                    "mock-model",
                    "--requests",
                    "1",
                    "--json",
                ]
            )
        self.assertEqual(return_code, 0)
        report = json.loads(output.getvalue())
        self.assertEqual(report["mode"], "live")
        self.assertEqual(report["requests"], 1)
        self.assertEqual(report["failed_requests"], 0)

    def test_endpoint_normalization_accepts_origin_base_and_full_urls(self):
        self.assertEqual(
            bench.completion_endpoint("http://localhost:8081"),
            "http://localhost:8081/v1/chat/completions",
        )
        self.assertEqual(
            bench.completion_endpoint("http://localhost:8081/v1"),
            "http://localhost:8081/v1/chat/completions",
        )
        self.assertEqual(
            bench.completion_endpoint("http://localhost:8081/v1/chat/completions"),
            "http://localhost:8081/v1/chat/completions",
        )

    def test_request_metrics_include_first_token_and_stream_completion(self):
        result = bench.request_once(
            self.server.url,
            {
                "model": "mock-model",
                "messages": [{"role": "user", "content": "hello"}],
            },
            stream=True,
        )
        self.assertIsNone(result.error, result.error)
        self.assertEqual(result.status, 200)
        self.assertGreaterEqual(result.latency_ms, 0)
        self.assertIsNotNone(result.ttft_ms)
        self.assertGreaterEqual(result.ttft_ms, 0)
        self.assertGreater(result.tokens, 0)
        self.assertTrue(result.done)


class FramingAndReportTests(unittest.TestCase):
    def test_sse_parser_handles_fragmented_crlf_and_multiline_data(self):
        parser = bench.SSEParser()
        wire = (
            "data: first\r\n"
            "data: continued\r\n"
            "\r\n"
            "data: second\n"
            "\n"
            "data: [DONE]\n"
            "\n"
        )
        events = []
        for character in wire:
            events.extend(parser.feed(character))
        events.extend(parser.finish())
        self.assertEqual(events, ["first\ncontinued", "second", "[DONE]"])

    def test_percentiles_and_summary_metrics_are_deterministic(self):
        self.assertEqual(bench.percentile([4, 1, 3, 2], 50), 2.5)
        self.assertEqual(bench.percentile([4, 1, 3, 2], 95), 3.85)
        results = [
            bench.RequestResult(latency_ms=10, status=200, ttft_ms=2, events=2, tokens=1),
            bench.RequestResult(latency_ms=20, status=200, ttft_ms=4, events=3, tokens=2),
            bench.RequestResult(latency_ms=30, status=500, error="HTTP 500"),
        ]
        summary = bench.build_summary(
            results,
            target_url="http://localhost:8081",
            model="mock-model",
            stream=True,
            concurrency=2,
            wall_time_seconds=2,
            mode="live",
            max_concurrent_streams=2,
            memory={"peak_rss_bytes": 1024, "peak_rss_mb": 0.001, "source": "test"},
        )
        self.assertEqual(summary["successful_requests"], 2)
        self.assertEqual(summary["failed_requests"], 1)
        self.assertEqual(summary["latency_ms"]["p50"], 15)
        self.assertEqual(summary["ttft_ms"]["p95"], 3.9)
        self.assertEqual(summary["sse"]["tokens"], 3)
        self.assertEqual(summary["sse"]["max_concurrent_streams"], 2)
        self.assertEqual(summary["memory"]["peak_rss_bytes"], 1024)

    def test_json_and_markdown_reports_are_clean_and_descriptive(self):
        summary = bench.build_summary(
            [bench.RequestResult(latency_ms=1, status=200, ttft_ms=0.5, events=1, tokens=1)],
            target_url="http://localhost:8081/v1/chat/completions",
            model="mock-model",
            stream=True,
            concurrency=1,
            wall_time_seconds=0.1,
            mode="mock",
            max_concurrent_streams=1,
            memory={"peak_rss_bytes": 2048, "peak_rss_mb": 0.002, "source": "test"},
        )
        json_report = bench.render_json(summary)
        decoded = json.loads(json_report)
        self.assertEqual(decoded["schema"], "bloodfrost-benchmark/v1")
        self.assertNotIn("api_key", decoded)
        markdown = bench.render_markdown(summary)
        self.assertIn("# Bloodfrost HTTP & SSE Benchmark", markdown)
        self.assertIn("Time to first token", markdown)
        self.assertIn("Peak RSS", markdown)

    def test_mock_cli_emits_machine_readable_json(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            return_code = bench.main(
                ["--requests", "2", "--concurrency", "2", "--stream", "--json"]
            )
        self.assertEqual(return_code, 0)
        report = json.loads(output.getvalue())
        self.assertEqual(report["mode"], "mock")
        self.assertEqual(report["requests"], 2)
        self.assertEqual(report["failed_requests"], 0)
        self.assertEqual(report["sse"]["concurrent_streams"], 2)


class StreamingMatrixTests(unittest.TestCase):
    def test_summary_separates_http_and_stream_errors_and_pairs_baselines(self):
        from benchmarks import ttfb
        samples = {"seconds": 0.5, "samples": [
            [200, 1, 100, 220], [200, 1, 300, 360], [200, 0, 0, 0], [502, 0, 0, 0],
        ]}
        direct = ttfb.summary("direct", 10, samples, None, 1000)
        self.assertEqual((direct["http_200"], direct["errors"], direct["rps"]), (3, 2, 8))
        self.assertEqual(direct["ttfb_us"]["p50"], 200)
        self.assertEqual(direct["total_us"]["p50"], 290)
        result = ttfb.summary("bloodfrost-vk", 10, {"seconds": 1, "samples": [[200, 1, 500, 700]]}, direct, 1024)
        self.assertEqual(result["added_ttfb_us"]["p50"], 300)
        self.assertEqual(result["added_ttfb_us"]["p95"], 210)
        self.assertEqual(result["post_burst_rss_bytes"], 1024)

    def test_connection_tracking_headroom_is_checked_between_bursts(self):
        from benchmarks import ttfb
        with mock.patch.object(ttfb, "conntrack", side_effect=[(8500, 10000), (1000, 10000)]), \
                mock.patch.object(ttfb.time, "sleep") as pause, contextlib.redirect_stderr(io.StringIO()):
            ttfb.wait_for_capacity(2000)
            pause.assert_called_once()
        with mock.patch.object(ttfb, "conntrack", return_value=(0, 10000)):
            with self.assertRaisesRegex(ValueError, "smaller"):
                ttfb.wait_for_capacity(10000)

    def test_failure_after_startup_reaps_the_child(self):
        from benchmarks import ttfb
        command = [sys.executable, "-c", "import time; print('ready', flush=True); time.sleep(30)"]
        with self.assertRaisesRegex(RuntimeError, "test failure"):
            with ttfb.process(command) as (ready, pid):
                self.assertEqual(ready, "ready")
                raise RuntimeError("test failure")
        with self.assertRaises(ChildProcessError):
            os.waitpid(pid, os.WNOHANG)

    def test_all_failures_do_not_report_a_zero_latency(self):
        from benchmarks import ttfb
        row = ttfb.summary("direct", 1, {"seconds": 1, "samples": [[0, 0, 0, 0]]}, None, None)
        self.assertIsNone(row["ttfb_us"]["p99"])
        self.assertIsNone(row["added_ttfb_us"]["p99"])
        self.assertEqual(row["errors"], 1)


if __name__ == "__main__":
    unittest.main()
