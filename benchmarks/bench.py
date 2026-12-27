#!/usr/bin/env python3
"""Reproducible HTTP and SSE benchmarks for Bloodfrost and compatible gateways.

Only the Python standard library is used.  The module can be imported by the
unit tests or executed directly; see benchmarks/README.md for examples.
"""

import argparse
import codecs
import http.client
import json
import math
import os
import resource
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from urllib.parse import urlsplit, urlunsplit


SCHEMA = "bloodfrost-benchmark/v1"
DEFAULT_MODEL = "mock-model"
DEFAULT_PROMPT = "benchmark"
MAX_MOCK_BODY_BYTES = 1024 * 1024


@dataclass
class RequestResult:
    """Measurements from one HTTP request.

    Latency includes connection setup and response-body consumption.  For SSE,
    TTFT is measured at the first content-bearing data event, not at headers.
    """

    latency_ms: float = 0.0
    status: int = 0
    ttft_ms: Optional[float] = None
    events: int = 0
    tokens: int = 0
    response_bytes: int = 0
    done: bool = False
    error: Optional[str] = None

    @property
    def ok(self) -> bool:
        return self.error is None and 200 <= self.status < 300


class SSEParser:
    """Incrementally decode SSE data fields, including fragmented CRLF input.

    ``feed`` returns complete data payloads.  ``finish`` flushes a final event
    when a server closes without a trailing blank line.  Comments and non-data
    fields are ignored as required by the SSE wire format.
    """

    def __init__(self) -> None:
        self._buffer = ""
        self._data_lines: List[str] = []

    def _pop_line(self, final: bool = False) -> Optional[str]:
        for index, character in enumerate(self._buffer):
            if character == "\n":
                line = self._buffer[:index]
                self._buffer = self._buffer[index + 1 :]
                return line
            if character == "\r":
                if index + 1 >= len(self._buffer) and not final:
                    # A CR at a chunk boundary may be half of CRLF.
                    return None
                if index + 1 < len(self._buffer) and self._buffer[index + 1] == "\n":
                    line = self._buffer[:index]
                    self._buffer = self._buffer[index + 2 :]
                else:
                    line = self._buffer[:index]
                    self._buffer = self._buffer[index + 1 :]
                return line
        if final and self._buffer:
            line = self._buffer
            self._buffer = ""
            return line
        return None

    def _process_line(self, line: str) -> Optional[str]:
        if line == "":
            if self._data_lines:
                event = "\n".join(self._data_lines)
                self._data_lines = []
                return event
            return None
        if line.startswith(":"):
            return None
        field, separator, value = line.partition(":")
        if not separator:
            value = ""
        elif value.startswith(" "):
            value = value[1:]
        if field == "data":
            self._data_lines.append(value)
        return None

    def feed(self, chunk: str) -> List[str]:
        self._buffer += chunk
        events: List[str] = []
        while True:
            line = self._pop_line()
            if line is None:
                break
            event = self._process_line(line)
            if event is not None:
                events.append(event)
        return events

    def finish(self) -> List[str]:
        events: List[str] = []
        while True:
            line = self._pop_line(final=True)
            if line is None:
                break
            event = self._process_line(line)
            if event is not None:
                events.append(event)
        if self._data_lines:
            events.append("\n".join(self._data_lines))
            self._data_lines = []
        return events


def percentile(values: Sequence[float], percent: float) -> float:
    """Return a linearly interpolated percentile of a non-empty sequence."""

    if not values:
        raise ValueError("percentile requires at least one value")
    if not 0 <= percent <= 100:
        raise ValueError("percent must be between 0 and 100")
    ordered = sorted(float(value) for value in values)
    if len(ordered) == 1:
        return ordered[0]
    position = (len(ordered) - 1) * percent / 100.0
    lower = int(math.floor(position))
    upper = int(math.ceil(position))
    if lower == upper:
        return ordered[lower]
    fraction = position - lower
    return ordered[lower] + (ordered[upper] - ordered[lower]) * fraction


def _rounded(value: Optional[float], digits: int = 3) -> Optional[float]:
    return None if value is None else round(float(value), digits)


def _percentile_summary(values: Sequence[float]) -> Dict[str, Any]:
    if not values:
        return {
            "count": 0,
            "min": None,
            "mean": None,
            "p50": None,
            "p95": None,
            "p99": None,
            "max": None,
        }
    return {
        "count": len(values),
        "min": _rounded(min(values)),
        "mean": _rounded(sum(values) / len(values)),
        "p50": _rounded(percentile(values, 50)),
        "p95": _rounded(percentile(values, 95)),
        "p99": _rounded(percentile(values, 99)),
        "max": _rounded(max(values)),
    }


def _safe_target_url(target_url: str) -> str:
    """Remove credentials and query data before putting a URL in a report."""

    parsed = urlsplit(target_url)
    if not parsed.scheme or not parsed.netloc:
        return target_url
    hostname = parsed.hostname or ""
    if ":" in hostname and not hostname.startswith("["):
        hostname = "[" + hostname + "]"
    netloc = hostname
    if parsed.port is not None:
        netloc += ":" + str(parsed.port)
    return urlunsplit((parsed.scheme, netloc, parsed.path, "", ""))


def build_summary(
    results: Sequence[RequestResult],
    *,
    target_url: str,
    model: str,
    stream: bool,
    concurrency: int,
    wall_time_seconds: float,
    mode: str,
    max_concurrent_streams: int = 0,
    memory: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Build the stable JSON/Markdown report representation."""

    successful = [result for result in results if result.ok]
    failed = [result for result in results if not result.ok]
    wall_time = max(float(wall_time_seconds), 0.000001)
    latency = [result.latency_ms for result in successful]
    ttft = [result.ttft_ms for result in successful if result.ttft_ms is not None]
    errors = [result.error or "request failed" for result in failed]
    summary: Dict[str, Any] = {
        "schema": SCHEMA,
        "mode": mode,
        "target": _safe_target_url(target_url),
        "model": model,
        "stream": stream,
        "requests": len(results),
        "concurrency": concurrency,
        "successful_requests": len(successful),
        "failed_requests": len(failed),
        "wall_time_seconds": _rounded(wall_time, 6),
        # RPS counts completed attempts; successful_rps excludes failures.
        "rps": _rounded(len(results) / wall_time),
        "successful_rps": _rounded(len(successful) / wall_time),
        "latency_ms": _percentile_summary(latency),
        "ttft_ms": _percentile_summary(ttft) if stream else None,
        "sse": {
            "enabled": stream,
            "events": sum(result.events for result in results),
            "tokens": sum(result.tokens for result in results),
            "concurrent_streams": min(concurrency, len(results)) if stream else 0,
            "max_concurrent_streams": max_concurrent_streams if stream else 0,
        },
        "memory": memory
        or {"peak_rss_bytes": None, "peak_rss_mb": None, "source": "unavailable"},
        "errors": errors,
    }
    return summary


def render_json(summary: Dict[str, Any]) -> str:
    """Serialize a report without timestamps or other non-deterministic fields."""

    return json.dumps(summary, indent=2, sort_keys=True, allow_nan=False) + "\n"


def _display(value: Any, suffix: str = "") -> str:
    if value is None:
        return "—"
    if isinstance(value, float):
        return f"{value:.3f}{suffix}"
    return f"{value}{suffix}"


def render_markdown(summary: Dict[str, Any]) -> str:
    """Render a compact human-readable report from a summary dictionary."""

    latency = summary["latency_ms"]
    ttft = summary["ttft_ms"] or {}
    sse = summary["sse"]
    memory = summary["memory"]
    lines = [
        "# Bloodfrost HTTP & SSE Benchmark",
        "",
        "| Setting | Value |",
        "|---|---|",
        f"| Mode | {summary['mode']} |",
        f"| Target | `{summary['target']}` |",
        f"| Model | `{summary['model']}` |",
        f"| Stream | {str(summary['stream']).lower()} |",
        f"| Requests | {summary['requests']} |",
        f"| Concurrency | {summary['concurrency']} |",
        "",
        "## Throughput and reliability",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Successful requests | {summary['successful_requests']} |",
        f"| Failed requests | {summary['failed_requests']} |",
        f"| Wall time | {_display(summary['wall_time_seconds'], ' s')} |",
        f"| RPS (attempts) | {_display(summary['rps'])} |",
        f"| RPS (successful) | {_display(summary['successful_rps'])} |",
        "",
        "## Latency and SSE time to first token",
        "",
        "All values are milliseconds; percentiles use linear interpolation.",
        "",
        "| Percentile | HTTP latency | Time to first token |",
        "|---|---:|---:|",
    ]
    for name in ("p50", "p95", "p99"):
        lines.append(
            f"| {name.upper()} | {_display(latency.get(name))} | "
            f"{_display(ttft.get(name))} |"
        )
    lines.extend(
        [
            "",
            "## Streams and memory",
            "",
            "| Metric | Value |",
            "|---|---|",
            f"| SSE events | {sse['events']} |",
            f"| Content tokens | {sse['tokens']} |",
            f"| Concurrent streams | {sse['concurrent_streams']} |",
            f"| Observed max concurrent streams | {sse['max_concurrent_streams']} |",
            f"| Peak RSS | {_display(memory.get('peak_rss_mb'), ' MiB')} |",
            f"| RSS source | {memory.get('source', 'unavailable')} |",
            "",
        ]
    )
    if summary["errors"]:
        lines.extend(["## Errors", ""])
        lines.extend(f"- {error}" for error in summary["errors"])
        lines.append("")
    return "\n".join(lines)


def _proc_rss(pid: int) -> Optional[Tuple[int, int]]:
    """Return (current RSS, high-water RSS) in bytes from procfs."""

    try:
        with open(f"/proc/{pid}/status", "r", encoding="ascii") as status_file:
            current = None
            high_water = None
            for line in status_file:
                if line.startswith("VmRSS:"):
                    current = int(line.split()[1]) * 1024
                elif line.startswith("VmHWM:"):
                    high_water = int(line.split()[1]) * 1024
        if current is None:
            return None
        return current, high_water if high_water is not None else current
    except (OSError, ValueError, IndexError):
        return None


def _resource_rss() -> Optional[int]:
    """Return this process's high-water RSS using the stdlib resource module."""

    try:
        usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # Linux reports KiB; macOS reports bytes.
        return int(usage) * (1 if sys.platform == "darwin" else 1024)
    except (AttributeError, OSError, ValueError):
        return None


def _ps_rss(pid: int) -> Optional[int]:
    """Fallback for platforms without procfs when a specific PID was requested."""

    try:
        completed = subprocess.run(
            ["ps", "-o", "rss=", "-p", str(pid)],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        if completed.returncode != 0:
            return None
        fields = completed.stdout.split()
        return int(fields[0]) * 1024 if fields else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


class PeakRSSSampler:
    """Sample a process high-water mark without adding a runtime dependency."""

    def __init__(self, pid: Optional[int] = None) -> None:
        self.pid = int(pid) if pid is not None else os.getpid()
        self._peak = 0
        self._source = "unavailable"
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def _sample(self) -> None:
        proc_values = _proc_rss(self.pid)
        if proc_values is not None:
            value = proc_values[1]
            source = f"/proc/{self.pid}/status"
        elif self.pid == os.getpid():
            value = _resource_rss()
            source = "resource"
        else:
            value = _ps_rss(self.pid)
            source = "ps (sampled)"
        if value is None:
            return
        with self._lock:
            self._peak = max(self._peak, int(value))
            self._source = source

    def start(self) -> "PeakRSSSampler":
        self._sample()
        # procfs high-water marks are cheap to poll.  The ps fallback also
        # benefits from sampling a separately running gateway on macOS.
        if os.path.exists(f"/proc/{self.pid}/status") or self.pid != os.getpid():
            self._thread = threading.Thread(
                target=self._sample_loop,
                name="bloodfrost-rss-sampler",
                daemon=True,
            )
            self._thread.start()
        return self

    def _sample_loop(self) -> None:
        while not self._stop.wait(0.01):
            self._sample()

    def stop(self) -> Dict[str, Any]:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
            self._thread = None
        self._sample()
        with self._lock:
            peak = self._peak or None
            source = self._source
        return {
            "peak_rss_bytes": peak,
            "peak_rss_mb": _rounded(peak / (1024 * 1024), 3) if peak else None,
            "source": source,
        }


class _MockHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class MockUpstreamHandler(BaseHTTPRequestHandler):
    """Deterministic echo upstream with no model or external network dependency."""

    protocol_version = "HTTP/1.1"
    server_version = "BloodfrostMock/1.0"
    sys_version = ""

    def log_message(self, format_string: str, *args: Any) -> None:
        # Benchmark output must remain clean and machine readable.
        return

    def date_time_string(self, timestamp: Optional[float] = None) -> str:
        # Keep the complete mock response reproducible, including headers.
        return "Thu, 01 Jan 1970 00:00:00 GMT"

    def _send_json(self, status: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def _read_payload(self) -> Dict[str, Any]:
        length_text = self.headers.get("Content-Length")
        if length_text is None:
            raise ValueError("Content-Length is required")
        length = int(length_text)
        if length < 0 or length > MAX_MOCK_BODY_BYTES:
            raise ValueError("invalid request body length")
        raw = self.rfile.read(length)
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("JSON body must be an object")
        return payload

    @staticmethod
    def _prompt(payload: Dict[str, Any]) -> str:
        messages = payload.get("messages")
        if not isinstance(messages, list) or not messages:
            return "mock"
        last = messages[-1]
        if not isinstance(last, dict) or not isinstance(last.get("content"), str):
            return "mock"
        return last["content"]

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        path = urlsplit(self.path).path
        if path == "/health":
            self._send_json(200, {"status": "ok"})
        elif path == "/v1/models":
            self._send_json(
                200,
                {"object": "list", "data": [{"id": DEFAULT_MODEL, "object": "model"}]},
            )
        else:
            self._send_json(404, {"error": {"message": "not found"}})

    def do_POST(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler API
        if urlsplit(self.path).path != "/v1/chat/completions":
            self._send_json(404, {"error": {"message": "not found"}})
            return
        try:
            payload = self._read_payload()
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"error": {"message": "invalid JSON request"}})
            return
        if payload.get("stream"):
            self._send_sse(payload)
        else:
            self._send_json(200, self._completion(payload))

    def _completion(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        prompt = self._prompt(payload)
        content = "echo: " + prompt
        prompt_tokens = len(prompt.split())
        completion_tokens = len(content.split())
        return {
            "id": "mock-completion",
            "object": "chat.completion",
            "created": 0,
            "model": payload.get("model", DEFAULT_MODEL),
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": "stop",
                }
            ],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            },
            "echo": payload,
        }

    def _write_chunk(self, chunk: bytes) -> None:
        self.wfile.write(f"{len(chunk):X}\r\n".encode("ascii"))
        self.wfile.write(chunk)
        self.wfile.write(b"\r\n")
        self.wfile.flush()

    def _send_sse(self, payload: Dict[str, Any]) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        prompt = self._prompt(payload)
        tokens = ["echo", ":", " ", prompt]
        try:
            for index, token in enumerate(tokens):
                delta: Dict[str, Any] = {"content": token}
                if index == 0:
                    delta["role"] = "assistant"
                event = {
                    "id": "mock-completion",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": payload.get("model", DEFAULT_MODEL),
                    "choices": [{"index": 0, "delta": delta, "finish_reason": None}],
                }
                encoded = json.dumps(event, separators=(",", ":")).encode("utf-8")
                self._write_chunk(b"data: " + encoded + b"\n\n")
            final_event = {
                "id": "mock-completion",
                "object": "chat.completion.chunk",
                "created": 0,
                "model": payload.get("model", DEFAULT_MODEL),
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": len(prompt.split()), "completion_tokens": 4},
            }
            encoded = json.dumps(final_event, separators=(",", ":")).encode("utf-8")
            self._write_chunk(b"data: " + encoded + b"\n\n")
            self._write_chunk(b"data: [DONE]\n\n")
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            # A benchmark client is allowed to cancel a stream.
            return


class MockUpstreamServer:
    """Context-managed local upstream with an OS-assigned port by default."""

    def __init__(self, host: str = "127.0.0.1", port: int = 0) -> None:
        self.httpd = _MockHTTPServer((host, port), MockUpstreamHandler)
        self._thread: Optional[threading.Thread] = None

    @property
    def url(self) -> str:
        host, port = self.httpd.server_address[:2]
        if host in ("0.0.0.0", "::"):
            host = "127.0.0.1"
        if ":" in host and not host.startswith("["):
            host = "[" + host + "]"
        return f"http://{host}:{port}"

    def start(self) -> "MockUpstreamServer":
        if self._thread is None:
            self._thread = threading.Thread(
                target=self.httpd.serve_forever,
                kwargs={"poll_interval": 0.01},
                name="bloodfrost-mock-upstream",
                daemon=True,
            )
            self._thread.start()
        return self

    def close(self) -> None:
        if self._thread is not None:
            self.httpd.shutdown()
            self._thread.join(timeout=2)
            self._thread = None
        self.httpd.server_close()

    def __enter__(self) -> "MockUpstreamServer":
        return self.start()

    def __exit__(self, exc_type: Any, exc_value: Any, traceback: Any) -> None:
        self.close()


def completion_endpoint(target_url: str) -> str:
    """Accept a gateway origin, /v1 base, or full completions endpoint."""

    parsed = urlsplit(target_url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("target URL must be an absolute http:// or https:// URL")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("credentials in target URLs are not supported; use --api-key")
    # Accessing port also validates malformed values such as ':not-a-port'.
    parsed.port
    path = parsed.path.rstrip("/")
    if path.endswith("/v1/chat/completions") or path.endswith("/chat/completions"):
        endpoint_path = path
    elif path.endswith("/v1"):
        endpoint_path = path + "/chat/completions"
    else:
        endpoint_path = path + "/v1/chat/completions"
    if not endpoint_path.startswith("/"):
        endpoint_path = "/" + endpoint_path
    return urlunsplit((parsed.scheme, parsed.netloc, endpoint_path, parsed.query, ""))


def _event_has_content(event: str) -> bool:
    """Distinguish content deltas from role/usage-only SSE events."""

    try:
        payload = json.loads(event)
    except (TypeError, json.JSONDecodeError):
        return True
    if not isinstance(payload, dict):
        return True
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return False
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        delta = choice.get("delta")
        if isinstance(delta, dict) and delta.get("content") is not None:
            return True
        message = choice.get("message")
        if isinstance(message, dict) and message.get("content") is not None:
            return True
    return False


def _read_sse_response(
    response: http.client.HTTPResponse,
    result: RequestResult,
    started: float,
) -> None:
    parser = SSEParser()
    decoder = codecs.getincrementaldecoder("utf-8")()

    def consume_event(event: str) -> None:
        if event.strip() == "[DONE]":
            result.done = True
            return
        result.events += 1
        if _event_has_content(event):
            if result.ttft_ms is None:
                result.ttft_ms = (time.perf_counter() - started) * 1000
            result.tokens += 1

    while True:
        raw_line = response.readline()
        if not raw_line:
            break
        result.response_bytes += len(raw_line)
        text = decoder.decode(raw_line)
        for event in parser.feed(text):
            consume_event(event)
    tail = decoder.decode(b"", final=True)
    if tail:
        for event in parser.feed(tail):
            consume_event(event)
    for event in parser.finish():
        consume_event(event)


def request_once(
    target_url: str,
    payload: Dict[str, Any],
    *,
    api_key: str = "",
    stream: bool = False,
    timeout: float = 30.0,
) -> RequestResult:
    """Perform one request and return measurements without raising HTTP errors."""

    started = time.perf_counter()
    result = RequestResult()
    connection: Optional[http.client.HTTPConnection] = None
    try:
        endpoint = completion_endpoint(target_url)
        parsed = urlsplit(endpoint)
        connection_class = (
            http.client.HTTPSConnection
            if parsed.scheme == "https"
            else http.client.HTTPConnection
        )
        connection = connection_class(parsed.hostname, parsed.port, timeout=timeout)
        request_payload = dict(payload)
        request_payload["stream"] = stream
        body = json.dumps(request_payload, separators=(",", ":"), sort_keys=True).encode(
            "utf-8"
        )
        headers = {
            "Content-Type": "application/json",
            "Content-Length": str(len(body)),
            "Connection": "close",
            "Accept": "text/event-stream" if stream else "application/json",
        }
        if api_key:
            headers["Authorization"] = "Bearer " + api_key
        path = urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
        connection.request("POST", path, body=body, headers=headers)
        response = connection.getresponse()
        result.status = response.status
        if not 200 <= response.status < 300:
            raw = response.read()
            result.response_bytes = len(raw)
            result.error = f"HTTP {response.status}"
            return result
        if stream:
            _read_sse_response(response, result, started)
            if result.events == 0 and not result.done:
                result.error = "no SSE data events"
        else:
            raw = response.read()
            result.response_bytes = len(raw)
            try:
                json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                result.error = "invalid JSON response"
    except Exception as exc:  # each worker must return a result, not kill the pool
        if result.error is None:
            result.error = f"{type(exc).__name__}: {exc}"
    finally:
        if connection is not None:
            connection.close()
        result.latency_ms = (time.perf_counter() - started) * 1000
    return result


def run_benchmark(
    target_url: str,
    *,
    model: str = DEFAULT_MODEL,
    api_key: str = "",
    concurrency: int = 1,
    requests: int = 20,
    stream: bool = False,
    timeout: float = 30.0,
    pid: Optional[int] = None,
    prompt: str = DEFAULT_PROMPT,
    mode: str = "live",
) -> Dict[str, Any]:
    """Run a fixed number of requests with a bounded thread pool."""

    if concurrency < 1:
        raise ValueError("concurrency must be at least 1")
    if requests < 1:
        raise ValueError("requests must be at least 1")
    if timeout <= 0:
        raise ValueError("timeout must be greater than 0")
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0,
        "max_tokens": 16,
        "stream": stream,
    }
    results: List[RequestResult] = []
    active_streams = 0
    max_active_streams = 0
    lock = threading.Lock()

    def worker(_: int) -> RequestResult:
        nonlocal active_streams, max_active_streams
        if stream:
            with lock:
                active_streams += 1
                max_active_streams = max(max_active_streams, active_streams)
        try:
            return request_once(
                target_url,
                payload,
                api_key=api_key,
                stream=stream,
                timeout=timeout,
            )
        finally:
            if stream:
                with lock:
                    active_streams -= 1

    sampler = PeakRSSSampler(pid).start()
    started = time.perf_counter()
    try:
        with ThreadPoolExecutor(max_workers=min(concurrency, requests)) as pool:
            futures = [pool.submit(worker, index) for index in range(requests)]
            results = [future.result() for future in futures]
    finally:
        wall_time = time.perf_counter() - started
        memory = sampler.stop()
    return build_summary(
        results,
        target_url=target_url,
        model=model,
        stream=stream,
        concurrency=concurrency,
        wall_time_seconds=wall_time,
        mode=mode,
        max_concurrent_streams=max_active_streams,
        memory=memory,
    )


def _positive_int(value: str) -> int:
    parsed = int(value)
    if parsed < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return parsed


def _port(value: str) -> int:
    parsed = int(value)
    if not 0 <= parsed <= 65535:
        raise argparse.ArgumentTypeError("must be between 0 and 65535")
    return parsed


def _positive_float(value: str) -> float:
    parsed = float(value)
    if parsed <= 0:
        raise argparse.ArgumentTypeError("must be greater than 0")
    return parsed


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Benchmark Bloodfrost or an OpenAI-compatible HTTP/SSE gateway."
    )
    parser.add_argument(
        "--target-url",
        help="gateway origin, /v1 base, or full /v1/chat/completions URL (live mode)",
    )
    parser.add_argument(
        "--api-key",
        help="bearer token; defaults to BLOODFROST_API_KEY when set",
    )
    parser.add_argument("--model", default=DEFAULT_MODEL, help="model name to request")
    parser.add_argument("--prompt", default=DEFAULT_PROMPT, help="deterministic user prompt")
    parser.add_argument(
        "--concurrency", type=_positive_int, default=1, help="maximum simultaneous requests"
    )
    parser.add_argument(
        "--requests", type=_positive_int, default=20, help="total requests to execute"
    )
    parser.add_argument("--stream", action="store_true", help="measure SSE and time to first token")
    parser.add_argument("--timeout", type=_positive_float, default=30.0, help="per-request timeout in seconds")
    parser.add_argument(
        "--pid",
        "--gateway-pid",
        dest="pid",
        type=_positive_int,
        help="gateway PID whose peak RSS should be sampled (default: benchmark process)",
    )
    parser.add_argument(
        "--mock",
        "--mock-upstream",
        dest="mock",
        action="store_true",
        help="use the in-process mock upstream when no target URL is supplied",
    )
    parser.add_argument(
        "--mock-serve",
        action="store_true",
        help="run a standalone mock upstream and print its URL for gateway configuration",
    )
    parser.add_argument("--mock-host", default="127.0.0.1", help=argparse.SUPPRESS)
    parser.add_argument("--mock-port", type=_port, default=0, help="mock port; 0 chooses a free port")
    parser.add_argument("--json", action="store_true", help="emit JSON instead of Markdown")
    parser.add_argument("--output", help="write the report to a file instead of stdout")
    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    api_key = args.api_key
    if api_key is None:
        api_key = os.environ.get("BLOODFROST_API_KEY", "")

    if args.mock_serve:
        if args.target_url or args.json or args.output:
            parser.error("--mock-serve cannot be combined with benchmark report options")
        with MockUpstreamServer(args.mock_host, args.mock_port) as server:
            print(f"Mock upstream listening on {server.url}", file=sys.stderr, flush=True)
            try:
                while True:
                    time.sleep(3600)
            except KeyboardInterrupt:
                pass
        return 0

    if args.target_url and args.mock:
        parser.error(
            "--mock and --target-url are mutually exclusive; use --mock-serve to configure a gateway"
        )
    try:
        if args.target_url:
            summary = run_benchmark(
                args.target_url,
                model=args.model,
                api_key=api_key,
                concurrency=args.concurrency,
                requests=args.requests,
                stream=args.stream,
                timeout=args.timeout,
                pid=args.pid,
                prompt=args.prompt,
                mode="live",
            )
        else:
            with MockUpstreamServer(args.mock_host, args.mock_port) as server:
                summary = run_benchmark(
                    server.url,
                    model=args.model,
                    api_key=api_key,
                    concurrency=args.concurrency,
                    requests=args.requests,
                    stream=args.stream,
                    timeout=args.timeout,
                    pid=args.pid,
                    prompt=args.prompt,
                    mode="mock",
                )
    except (OSError, ValueError) as exc:
        parser.error(str(exc))

    report = render_json(summary) if args.json else render_markdown(summary)
    if args.output:
        Path(args.output).write_text(report, encoding="utf-8")
    else:
        sys.stdout.write(report)
    return 1 if summary["failed_requests"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
