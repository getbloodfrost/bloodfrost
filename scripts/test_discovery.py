"""Real, local HTTP exercise for admin-only upstream model discovery."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import time

from integration_test import http_json, start_gateway

ENDPOINT = "/api/providers/models"
SECRET = "discovery-provider-only"


class Catalog(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_GET(self):
        self.server.requests.append((self.path, dict(self.headers)))
        mode = self.server.mode
        if mode == "timeout":
            time.sleep(5)
            return
        if mode == "oversize":
            self.send_response(200)
            self.send_header("Content-Length", str(3 * 1024 * 1024))
            self.end_headers()
            time.sleep(5)
            return
        payload = {"data": [{"id": "vendor/chat", "metadata": SECRET}, {"id": "embed"}, {"id": "vendor/chat"}]}
        if mode == "many":
            payload = {"data": [{"id": f"m{i}"} for i in range(1025)]}
        if mode == "bad":
            payload = {"data": [{"id": "ok"}, {"name": SECRET}]}
        if mode == "echo":
            payload = {"data": [{"id": f"token-{SECRET}"}]}
        if mode == "chunked":
            payload = {"data": [{"id": "small-π"}], "has_more": True}
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(401 if mode == "denied" else 200)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        if mode == "chunked":
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for byte in body:
                self.wfile.write(b"1\r\n" + bytes([byte]) + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")
            return
        self.send_header("Content-Length", str(len(body) + (mode == "truncated")))
        self.end_headers()
        self.wfile.write(body)


def check(binary: Path):
    with ThreadingHTTPServer(("127.0.0.1", 0), Catalog) as server, tempfile.TemporaryDirectory() as td:
        server.requests = []
        server.mode = "normal"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        addr = f"127.0.0.1:{server.server_port}"
        cfg = Path(td) / "config.json"
        cfg.write_text(json.dumps({
            "state_dir": td,
            "upstreams": [
                {"name": "local", "addr": addr + "/prefix/v1", "api_key_env": "BF_TEST_DISCOVERY"},
                {"name": "alt", "addr": addr + "/ignored", "base_path": "/custom", "provider": "anthropic",
                 "api_key": SECRET, "anthropic_version": "2023-06-01"},
                {"name": "missing", "addr": addr, "api_key_env": "BF_TEST_UNSET"},
            ],
            "routes": [{"model": "chat", "targets": [{"upstream": "local", "model": "vendor/chat"}]}],
        }))
        with start_gateway(binary, ["--config", str(cfg)], {"BF_TEST_DISCOVERY": SECRET, "BF_TEST_UNSET": ""}) as (port, _):
            def post(body, headers, expected=200, path=ENDPOINT):
                code, fields, data = http_json(port, "POST", path, body, headers)
                assert code == expected, (path, code, expected, data)
                if path == ENDPOINT:
                    assert SECRET not in json.dumps(data)
                    if code == 200:
                        assert fields["cache-control"] == "no-store"
                return data

            owner = {"email": "owner@example.test", "password": "catalog-password"}
            member = dict(owner, email="member@example.test")
            post(owner, {}, 201, "/api/auth/bootstrap")
            token = post(owner, {}, path="/api/auth/login")["token"]
            admin = {"Authorization": "Bearer " + token, "X-Custom": "private"}
            uid = post(dict(member, role="member"), admin, 201, "/api/users")["id"]
            team = post({"name": "north", "allowed_models": ["chat"]}, admin, 201, "/api/teams")["id"]
            post({"user_id": uid, "role": "admin"}, admin, 201, f"/api/teams/{team}/members")
            member_token = post(member, {}, path="/api/auth/login")["token"]
            virtual = post({"name": "test-key", "team_id": team}, admin, 201, "/api/virtual-keys")["key"]
            cookie = {"Cookie": "bf_session=" + token}
            local = {"upstream": "local"}
            post(local, {}, 401)
            post(local, {"Authorization": "Bearer " + virtual}, 401)
            post(local, {"Authorization": "Bearer " + member_token}, 403)
            post(local, dict(cookie, Origin="https://elsewhere.test"), 403)
            for bad in [{}, "all", {"upstream": "all"}, {"upstream": addr}, dict(local, path="/custom")]:
                post(bad, admin, 400)
            post({"upstream": "missing"}, admin, 409)
            assert server.requests == []

            listed = http_json(port, "GET", "/v1/models")[2]
            assert post(local, admin) == {"upstream": "local", "models": ["vendor/chat", "embed"], "has_more": False}
            path, headers = server.requests[-1]
            assert path == "/prefix/v1/models"
            assert headers["Authorization"] == "Bearer " + SECRET
            assert set(k.lower() for k in headers) == {"host", "authorization", "connection"}
            server.mode = "chunked"
            alt = post({"upstream": "alt"}, dict(cookie, Origin=f"http://127.0.0.1:{port}"))
            assert alt == {"upstream": "alt", "models": ["small-π"], "has_more": True}
            path, headers = server.requests[-1]
            assert path == "/custom/v1/models"
            assert headers["x-api-key"] == SECRET and headers["anthropic-version"] == "2023-06-01"
            assert "Cookie" not in headers and "Authorization" not in headers
            server.mode = "many"
            many = post(local, admin)
            assert many["models"] == [f"m{i}" for i in range(1024)] and many["has_more"]
            for mode in ["denied", "bad", "echo", "truncated", "oversize", "timeout"]:
                server.mode = mode
                start = time.monotonic()
                post(local, admin, 502)
                assert time.monotonic() - start < (3.8 if mode == "timeout" else 2), mode
            assert http_json(port, "GET", "/v1/models")[2] == listed
            assert http_json(port, "GET", "/health")[0] == 200
        server.shutdown()
    print("PASS provider model discovery")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, required=True)
    check(parser.parse_args().binary.resolve())
