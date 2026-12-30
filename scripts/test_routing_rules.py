"""Loopback acceptance checks for weighted routes, conditions and required headers."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import contextlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading

from integration_test import http_json, http_raw, start_gateway


class Upstream(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_POST(self):
        incoming = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        data = {"target": self.server.target, "model": incoming["model"]}
        if incoming.get('stream') and incoming['model'].startswith('test/'):
            data['stream_options'] = incoming.get('stream_options')
        self.server.calls.append((self.path, self.headers, data))
        status = 503 if incoming["model"] == "retry-me" else 200
        status = self.server.status_by_key.get(self.headers.get("Authorization"), status)
        payload = json.dumps(data).encode()
        is_stream = 'stream_options' in data
        if is_stream:
            payload = b'data: ' + payload + b'\n\ndata: {"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\ndata: [DONE]\n\n'
        self.send_response(status)
        self.send_header("Content-Type", "text/event-stream" if is_stream else "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if status == 200 and is_stream and self.server.finish_stream is not None:
            first, rest = payload.split(b"\n\n", 1)
            self.wfile.write(first + b"\n\n")
            self.wfile.flush()
            assert self.server.finish_stream.wait(8)
            payload = rest
        self.wfile.write(payload)


@contextlib.contextmanager
def upstream(name):
    with ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as server:
        server.target = name
        server.status_by_key = {}
        server.finish_stream = None
        server.calls = []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join()


def check(binary: Path) -> None:
    with tempfile.TemporaryDirectory() as td, upstream("west") as west, upstream("east") as east:
        path = Path(td) / "routes.json"
        first = {"upstream": "west", "model": "one"}
        second = {"upstream": "east", "model": "two", "weight": 100}
        route = {
            "model": "chat",
            "aliases": ["fast"],
            "targets": [first, second],
            "rules": [
                {"when": {"header": "X-Region", "equals": "west", "stream": False}, "targets": [first]},
                {"when": {"path": "/v1/embeddings"}, "targets": [second]},
                {"when": {"min_body_bytes": 2048}, "targets": [first]},
                {"when": {"header": "X-Region", "equals": "retry"},
                 "targets": [first, dict(second, model="retry-me")]},
            ],
        }
        cfg = {
            "upstreams": [{"name": s.target, "addr": f"127.0.0.1:{s.server_port}"} for s in (west, east)],
            "routes": [route],
            "required_headers": ["X-Trace-Id"],
        }

        def validate(config, valid):
            path.write_text(json.dumps(config))
            proc = subprocess.run([binary, "--validate-config", path], capture_output=True, timeout=5)
            assert (proc.returncode == 0) == valid, (valid, config, proc.stdout, proc.stderr)

        for bad in [
            {"when": {"team_id": 1}, "targets": [dict(first, upstream="unknown")]},
            {"when": {}, "targets": [first]},
            {"when": {"stream": True, "kye_id": 2}, "targets": [first]},
            {"when": {"min_body_bytes": 5, "max_body_bytes": 4}, "targets": [first]},
            {"when": {"header": "Authorization", "equals": "secret"}, "targets": [first]},
            {"when": {"team_id": 1}, "targets": []},
        ]:
            validate(dict(cfg, routes=[dict(route, rules=[bad])]), False)
        validate(dict(cfg, required_headers=["bad name"]), False)
        validate(dict(cfg, required_headers=["X-Goog-Api-Key"]), False)
        validate(dict(cfg, required_headers=["X-ID", "x-id"]), False)
        validate(dict(cfg, routes=[dict(route, targets=[dict(first, weight=2**64 - 1), second])]), False)
        validate(cfg, True)
        headers = {"x-trace-id": "opaque"}
        with start_gateway(binary, ["--config", str(path)]) as (port, _):
            def ask(extra=None, model="fast", endpoint="/v1/chat/completions", **payload):
                code, _, data = http_json(port, "POST", endpoint, {"model": model, **payload},
                                           {**headers, **(extra or {})})
                assert code == 200, (code, data)
                return data

            for endpoint in ("/v1/chat/completions", "/mcp"):
                for bad_headers in ({}, {"x-trace-id": "  "}, {"x-trace-id": "a", "X-Trace-ID": "b"}):
                    code, _, data = http_json(port, "POST", endpoint, {"model": "chat"}, bad_headers)
                    assert code == 400 and data["error"]["type"] == "missing_required_header", data
            assert not west.calls and not east.calls
            assert ask() == {"target": "east", "model": "two"}
            assert ask({"x-region": "west"}) == {"target": "west", "model": "one"}
            assert ask({"x-region": "west"}, endpoint="/v1/embeddings")["target"] == "west"
            assert ask({"x-region": "west"}, stream=True)["target"] == "east"
            assert ask(model="chat", prompt="x" * 2048)["target"] == "west"
            assert ask({"x-region": "retry"})["target"] == "west"
            assert east.calls[-1][2]["model"] == "retry-me"
            assert all("X-Trace-Id" not in h and "X-Region" not in h for _, h, _ in west.calls + east.calls)
            # Bind to the first successful fallback, then avoid the failing target.
            sticky = {"X-Bf-Session-Id": "conversation", "x-region": "retry", "X-Bf-Session-Ttl": "5m"}
            assert ask(sticky)["target"] == "west"
            failed = len(east.calls)
            assert ask(sticky, model="chat")["target"] == "west"
            assert len(east.calls) == failed, "did not reuse the successful fallback"
            assert ask({**sticky, "x-bf-session-affinity": "off"})["target"] == "west"
            assert len(east.calls) == failed + 1
            assert ask({**sticky, "x-bf-session-id": "different", "X-Bf-Session-Id": "duplicate"})["target"] == "west"
            assert len(east.calls) == failed + 2
            assert ask({"X-Bf-Session-Id": "conversation"},endpoint="/v1/embeddings")["target"] == "east"
            assert all("X-Bf-Session-Id" not in h for _, h, _ in west.calls + east.calls)
            public = http_json(port, "GET", "/api/providers")[2]
            assert "X-Region" not in str(public), public

        # A failed attempt consumes a slot. Cache hits consume none. Concurrent
        # requests to other aliases and routes share one meter per upstream.
        limited = dict(cfg, upstreams=[dict(u, rpm_limit=n) for u, n in zip(cfg["upstreams"], (1, 4))],
                       routes=[dict(route, rules=[], targets=[dict(first, model="retry-me"), dict(second, weight=0)]),
                               {"model": "other", "targets": [first, dict(second, weight=0)]}],
                       cache_max_entries=10, cache_ttl_secs=60)
        validate(limited, True)
        west.calls.clear()
        east.calls.clear()
        with start_gateway(binary, ["--config", str(path)]) as (port, _):
            for _ in range(2):
                assert ask(temperature=0)["target"] == "east"
            assert len(west.calls) == len(east.calls) == 1

            def send(i):
                code, _, data = http_json(port, "POST", "/v1/chat/completions",
                                           {"model": "other" if i % 2 else "chat"}, headers)
                if code == 200:
                    assert data["target"] == "east", data
                else:
                    assert code == 429 and data["error"]["type"] == "upstream_rate_limited", data
                return code

            with ThreadPoolExecutor(max_workers=6) as pool:
                statuses = list(pool.map(send, range(12)))
            assert statuses.count(200) == 3 and statuses.count(429) == 9, statuses
            assert ask(temperature=0)["target"] == "east"
            assert len(west.calls) == 1 and len(east.calls) == 4
        print("PASS per-upstream RPM across retries, cache hits, aliases and concurrent requests")

        # Authenticated routing uses server-assigned IDs, not client hints.
        cfg["state_dir"] = str(Path(td) / "state")
        path.write_text(json.dumps(cfg))
        creds = {"email": "operator@example.test", "password": "routing-pass-456"}
        with start_gateway(binary, ["--config", str(path)]) as (port, _):
            assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
            token = http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
            admin = {"Authorization": f"Bearer {token}"}
            team = http_json(port, "POST", "/api/teams", {"name": "local", "allowed_models": ["chat"]}, admin)[2]
            keys = [http_json(port, "POST", "/api/virtual-keys", {"name": n, "team_id": team["id"]}, admin)[2]
                    for n in ("A", "B")]
        route["rules"] = [{"when": {"team_id": team["id"], "key_id": keys[0]["id"]}, "targets": [first]}]
        cfg["upstreams"] = [dict(u, rpm_limit=n) for u, n in zip(cfg["upstreams"], (2, 1))]
        validate(cfg, True)
        with start_gateway(binary, ["--config", str(path)]) as (port, _):
            for key, target in zip(keys, ("west", "east")):
                auth = {"Authorization": "Bearer " + key["key"], "X-Key-Id": str(keys[0]["id"])}
                assert http_json(port, "POST", "/v1/chat/completions", {"model": "chat"}, auth)[0] == 400
                assert ask(auth)["target"] == target
            # Key B skips a full primary. Only the actual attempt counts.
            assert ask(auth)["target"] == "west"
            code, _, data = http_json(port, "POST", "/v1/chat/completions", {"model": "chat"}, {**headers, **auth})
            assert code == 429 and data["error"]["type"] == "upstream_rate_limited", data
            limited, skipped = http_json(port, "GET", "/api/governance/logs?limit=2", headers=admin)[2]["logs"]
            assert limited["outcome"] == "upstream_rate_limited" and limited["attempts"] == 0, limited
            assert skipped["upstream"] == "west" and skipped["attempts"] == 1 and skipped["failovers"] == 0, skipped

        # Check each actual data path on loopback. Overrides must not retain
        # a vendor prefix, duplicate /v1, or carry client credentials.
        names = ("groq", "together", "mistral", "deepseek", "xai",
                 "cerebras", "fireworks", "perplexity", "ollama")
        providers = [{"name": n, "provider": n, "api_key": f"test-only-{n}",
                      "addr": f"http://127.0.0.1:{east.server_port}/{n}/v1"} for n in names]
        routes = [{"model": n, "targets": [{"upstream": n, "model": f"test/{n}"}]} for n in names]
        validate({"upstreams": providers, "routes": routes}, True)
        with start_gateway(binary, ["--config", str(path)]) as (port, _):
            for name in names:
                data = ask({"Authorization": "Bearer test-client-credential"}, model=name)
                assert data["model"] == f"test/{name}"
                target_path, forwarded, _ = east.calls[-1]
                assert target_path == f"/{name}/v1/chat/completions", target_path
                assert forwarded.get_all("Authorization") == [f"Bearer test-only-{name}"]
                assert "X-Trace-Id" not in forwarded
                for endpoint in ("/v1/chat/completions", "/v1/completions"):
                    code, _, wire = http_raw(port, "POST", endpoint, {"model": name, "stream": True}, headers)
                    assert code == 200 and wire.startswith(b"data: ") and wire.endswith(b"data: [DONE]\n\n")
                    streamed = json.loads(wire.splitlines()[0][6:])
                    assert streamed["stream_options"] == {"include_usage": True}, (name, streamed)
            assert b"bloodfrost_tokens_total 90\n" in http_raw(port, "GET", "/metrics")[2]
            assert "test-only" not in str(http_json(port, "GET", "/api/providers")[2])
        print("PASS routing conditions, alias grants, weighting, failover, required headers, redaction")
        print(f"PASS {len(names)} preset path overrides and authorization isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    check(parser.parse_args().binary.resolve())
