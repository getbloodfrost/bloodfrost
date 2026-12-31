#!/usr/bin/env python3
"""Exercise semantic caching over real HTTP with a deterministic loopback embedder."""

import argparse
import json
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from integration_test import http_json, start_gateway


def verify(binary: Path) -> None:
    embeddings = []
    generations = []

    class Upstream(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            status = 200
            no_store = False
            if self.path == "/embed/v1/embeddings":
                assert self.headers["Authorization"] == "Bearer fixture-embedder"
                assert not self.headers.get("X-Internal")
                assert payload["model"] == "tiny"
                text = payload["input"]
                embeddings.append(text)
                vector = [1, 0] if text == "tea" else [5, 0.1]
                if text == "coffee":
                    vector = [0, 1]
                if text == "bad":
                    vector = [0, 0]
                if text == "unavailable":
                    status = 503
                no_store = text == "embedding-private"
                response = {"data": [{"embedding": vector}]}
            else:
                assert self.path == "/v1/chat/completions"
                assert not self.headers.get("Authorization")
                text = payload["messages"][-1]["content"]
                generations.append(text)
                no_store = text == "private"
                response = {"choices": [{"message": {"role": "assistant", "content": text}}]}
            raw = json.dumps(response).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            chunked = self.path == "/embed/v1/embeddings" and text == "cuppa"
            if chunked:
                self.send_header("Transfer-Encoding", "chunked")
                raw = f"{len(raw):x}\r\n".encode() + raw + b"\r\n0\r\n\r\n"
            else:
                self.send_header("Content-Length", str(len(raw)))
            if no_store:
                self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        address = f"127.0.0.1:{server.server_port}"
        cfg = Path(td) / "config.json"
        config = {
            "state_dir": td, "cache_max_entries": 12,
            "upstreams": [{"name": "local", "addr": address},
                          {"name": "encoder", "addr": address, "base_path": "/embed",
                           "api_key_env": "TEST_EMBEDDING_TOKEN"}],
            "semantic_cache": {"upstream": "encoder", "model": "tiny", "threshold": 0.98},
            "routes": [{"model": "chat", "aliases": ["compat"],
                        "targets": [{"upstream": "local", "model": "resolved"}]}],
        }
        cfg.write_text(json.dumps(config))
        try:
            with start_gateway(binary, ["--config", str(cfg)], {"TEST_EMBEDDING_TOKEN": "fixture-embedder"}) as (port, _):
                credentials = {"email": "operator@example.test", "password": "test-semantic-password"}
                assert http_json(port, "POST", "/api/auth/bootstrap", credentials)[0] == 201
                session = http_json(port, "POST", "/api/auth/login", credentials)[2]["token"]
                admin = {"Authorization": f"Bearer {session}"}
                keys = []
                for group in ("first", "second"):
                    team = http_json(port, "POST", "/api/teams", {"name": group, "allowed_models": ["chat"]}, admin)[2]
                    for name in ("left", "right"):
                        key = http_json(port, "POST", "/api/virtual-keys", {"team_id": team["id"], "name": name}, admin)[2]
                        keys.append(key)

                def chat(text, *, who=0, headers=None, **options):
                    body = {"model": "chat", "temperature": 0, "messages": [{"role": "user", "content": text}], **options}
                    headers = {"Authorization": "Bearer " + keys[who]["key"], "X-Internal": "untrusted", **(headers or {})}
                    status, meta, response = http_json(port, "POST", "/v1/chat/completions", body, headers)
                    assert status == 200, (status, response)
                    return meta.get("x-bloodfrost-cache"), response["choices"][0]["message"]["content"]

                assert chat("tea") == ("MISS", "tea")
                assert chat("tea") == ("HIT", "tea")
                assert chat("cuppa", model="compat") == ("HIT", "tea")
                assert embeddings == ["tea", "cuppa"] and generations == ["tea"]
                assert chat("coffee") == ("MISS", "coffee")
                assert chat("cuppa", max_tokens=8) == ("MISS", "cuppa")
                assert chat("cuppa", who=1) == ("MISS", "cuppa")
                assert chat("cuppa", who=2) == ("MISS", "cuppa")
                for text in ("bad", "unavailable", "embedding-private"):
                    assert chat(text) == ("MISS", text)
                before = len(embeddings)
                assert chat("bypass", headers={"Cache-Control": "no-store"}) == (None, "bypass")
                assert chat("exact-only", headers={"X-Bloodfrost-Cache": "exact"}) == ("MISS", "exact-only")
                assert chat("tools", tools=[]) == ("MISS", "tools")
                history = [{"role": "system", "content": "history"}, {"role": "user", "content": "cuppa"}]
                assert chat("cuppa", messages=history) == ("MISS", "cuppa")
                assert chat("cuppa", n=2) == ("MISS", "cuppa")
                assert chat("first", stream=True) == (None, "first")
                assert len(embeddings) == before
                assert chat("private", max_tokens=20)[1] == "private"
                assert chat("private", max_tokens=20)[1] == "private"
                assert generations.count("private") == 2
                logs = http_json(port, "GET", "/api/governance/logs?limit=50", headers=admin)[2]["logs"]
                assert sum(log["cache_status"] == "hit" for log in logs) == 2
            for invalid in ({"threshold": 1.1}, {"upstream": "missing"}, {"model": ""}):
                cfg.write_text(json.dumps({**config, "semantic_cache": {**config["semantic_cache"], **invalid}}))
                assert subprocess.run([binary, "--validate-config", cfg], capture_output=True).returncode != 0
        finally:
            server.shutdown()
            worker.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True, type=Path)
    verify(parser.parse_args().binary.resolve())
    print("PASS semantic cache")
