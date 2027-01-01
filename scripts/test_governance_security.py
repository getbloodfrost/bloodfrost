"""Loopback acceptance checks for governance and RBAC security fixes.

Run with: python3 scripts/test_governance_security.py --binary /tmp/bloodfrost
"""

import argparse
import http.client
import json
import socket
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from integration_test import http_json, start_gateway


class StreamingUpstream(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        length = int(self.headers.get("content-length", "0"))
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        self.server.served += 1
        if payload.get("stream"):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Transfer-Encoding", "chunked")
            self.send_header("Connection", "close")
            self.end_headers()
            content = "token " * 350
            first = (
                "data: "
                + json.dumps({
                    "id": "chatcmpl-1",
                    "object": "chat.completion.chunk",
                    "choices": [{"index": 0, "delta": {"content": content}, "finish_reason": None}],
                })
                + "\n\n"
            ).encode("utf-8")
            try:
                self._write_chunk(first)
                self.wfile.flush()
                time.sleep(0.25)
                usage = (
                    "data: "
                    + json.dumps({
                        "id": "chatcmpl-1",
                        "object": "chat.completion.chunk",
                        "choices": [],
                        "usage": {"prompt_tokens": 10, "completion_tokens": 490, "total_tokens": 500},
                    })
                    + "\n\n"
                    + "data: [DONE]\n\n"
                ).encode("utf-8")
                self._write_chunk(usage)
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            return

        body = json.dumps({
            "id": "chatcmpl-plain",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
        }).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _write_chunk(self, data: bytes):
        self.wfile.write(f"{len(data):x}\r\n".encode("ascii") + data + b"\r\n")

    def log_message(self, *_):
        pass


def send_stream_and_abort(port: int, api_key: str, max_tokens: int = 500) -> int:
    """Send a streaming chat completion and disconnect right after receiving content."""
    body = json.dumps({
        "model": "chat",
        "stream": True,
        "max_tokens": max_tokens,
        "messages": [{"role": "user", "content": "hello world"}],
    }).encode("utf-8")
    req = (
        f"POST /v1/chat/completions HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        f"Authorization: Bearer {api_key}\r\n"
        f"Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        f"Connection: close\r\n\r\n"
    ).encode("ascii") + body
    with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
        sock.sendall(req)
        buf = b""
        while b"token " not in buf:
            chunk = sock.recv(4096)
            if not chunk:
                break
            buf += chunk
        status_line = buf.split(b"\r\n", 1)[0].decode("ascii", errors="replace")
        parts = status_line.split(" ")
        return int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0


def send_stream_complete(port: int, api_key: str, max_tokens: int = 500) -> int:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    body = json.dumps({
        "model": "chat",
        "stream": True,
        "max_tokens": max_tokens,
        "messages": [{"role": "user", "content": "hello world"}],
    })
    conn.request("POST", "/v1/chat/completions", body, {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    })
    resp = conn.getresponse()
    resp.read()
    conn.close()
    return resp.status


def check(binary: Path, driver: str):
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), StreamingUpstream) as up:
        up.served = 0
        threading.Thread(target=up.serve_forever, daemon=True).start()
        cfg = Path(td) / "config.json"
        cfg.write_text(json.dumps({
            "storage": {"driver": driver},
            "state_dir": td,
            "upstreams": [{"name": "local", "addr": f"127.0.0.1:{up.server_port}"}],
            "routes": [{
                "model": "chat",
                "targets": [{"upstream": "local", "model": "chat"}],
                "input_cost_per_1m_usd": 5.0,
                "output_cost_per_1m_usd": 15.0,
            }],
        }))
        args = ["--config", str(cfg)]

        def call(port, method, path, body=None, status=200, headers=None):
            code, _, data = http_json(port, method, path, body, headers or {})
            assert code == status, (driver, path, code, status, data)
            return data

        root_creds = {"email": "root@example.test", "password": "root-password-123"}

        # Phase 1: set up accounts, test all three scenarios, then restart to check persistence.
        with start_gateway(binary, args) as (port, _):
            call(port, "POST", "/api/auth/bootstrap", root_creds, 201)
            root_tok = call(port, "POST", "/api/auth/login", root_creds)["token"]
            root_hdr = {"Authorization": f"Bearer {root_tok}"}

            # --- Finding 1: streaming disconnect before usage chunk must still charge budget ---
            team1 = call(port, "POST", "/api/teams", {
                "name": "budget-team",
                "allowed_models": ["chat"],
                "limits": [{"window_seconds": 3600, "max_tokens": 2500}],
            }, 201, root_hdr)["id"]
            k_abort = call(port, "POST", "/api/virtual-keys", {
                "team_id": team1, "name": "abort-key", "max_tokens": 1000,
            }, 201, root_hdr)
            k_ctrl = call(port, "POST", "/api/virtual-keys", {
                "team_id": team1, "name": "ctrl-key", "max_tokens": 1000,
            }, 201, root_hdr)

            # Repeatedly abort before the final SSE usage chunk: must charge and hit 429.
            statuses = []
            for _ in range(5):
                st = send_stream_and_abort(port, k_abort["key"], max_tokens=500)
                statuses.append(st)
                time.sleep(0.15)
            assert statuses == [200, 429, 429, 429, 429], f"abandoned streams bypassed token cap: {statuses}"

            # Even smaller subsequent aborted requests drain the remaining budget to 429.
            small_statuses = []
            for _ in range(5):
                st = send_stream_and_abort(port, k_abort["key"], max_tokens=250)
                small_statuses.append(st)
                time.sleep(0.15)
            assert 429 in small_statuses, f"smaller abandoned streams bypassed cap: {small_statuses}"

            # Verify non-disconnecting control still works as expected.
            assert send_stream_complete(port, k_ctrl["key"], max_tokens=500) == 200
            time.sleep(0.1)
            assert send_stream_complete(port, k_ctrl["key"], max_tokens=500) == 200
            time.sleep(0.1)
            assert send_stream_complete(port, k_ctrl["key"], max_tokens=500) == 429

            keys_after = call(port, "GET", "/api/virtual-keys", None, 200, root_hdr)["keys"]
            abort_rec = next(k for k in keys_after if k["id"] == k_abort["id"])
            assert abort_rec["total_tokens"] >= 750, abort_rec
            assert abort_rec["cost_microusd"] > 0, abort_rec

            # --- Finding 2: pending admin invitation invalidated on inviter demote/disable ---
            admin2 = call(port, "POST", "/api/users", {
                "email": "admin2@example.test", "password": "admin2-password-123", "role": "admin",
            }, 201, root_hdr)
            admin3 = call(port, "POST", "/api/users", {
                "email": "admin3@example.test", "password": "admin3-password-123", "role": "admin",
            }, 201, root_hdr)
            a2_tok = call(port, "POST", "/api/auth/login", {
                "email": "admin2@example.test", "password": "admin2-password-123",
            })["token"]
            a3_tok = call(port, "POST", "/api/auth/login", {
                "email": "admin3@example.test", "password": "admin3-password-123",
            })["token"]
            inv_demoted = call(port, "POST", "/api/invitations", {
                "email": "backdoor1@example.test", "role": "admin",
            }, 201, {"Authorization": f"Bearer {a2_tok}"})
            inv_disabled = call(port, "POST", "/api/invitations", {
                "email": "backdoor2@example.test", "role": "admin",
            }, 201, {"Authorization": f"Bearer {a3_tok}"})

            # Demote + disable admin2; disable admin3.
            call(port, "PUT", f"/api/users/{admin2['id']}/role", {"role": "member"}, 200, root_hdr)
            call(port, "PUT", f"/api/users/{admin2['id']}/status", {"disabled": True}, 200, root_hdr)
            call(port, "PUT", f"/api/users/{admin3['id']}/status", {"disabled": True}, 200, root_hdr)

            # Admin2's session is revoked (401), and both invitations are gone (410).
            call(port, "GET", "/api/users", None, 401, {"Authorization": f"Bearer {a2_tok}"})
            for inv in (inv_demoted, inv_disabled):
                call(port, "GET", f"/api/auth/invite?token={inv['token']}", None, 410)
                call(port, "POST", "/api/auth/accept-invite", {
                    "token": inv["token"], "password": "attacker-password-123",
                }, 410)

            # --- Finding 3: pre-creating 6 keys before traffic cannot exceed per-member RPM ---
            member = call(port, "POST", "/api/users", {
                "email": "member@example.test", "password": "member-password-123", "role": "member",
            }, 201, root_hdr)
            team_rpm = call(port, "POST", "/api/teams", {
                "name": "rpm-team",
                "allowed_models": ["chat"],
                "members_can_create_keys": True,
                "max_keys_per_member": 0,
                "default_key_rpm_limit": 5,
            }, 201, root_hdr)["id"]
            call(port, "POST", f"/api/teams/{team_rpm}/members", {
                "user_id": member["id"], "role": "member",
            }, 201, root_hdr)
            member_tok = call(port, "POST", "/api/auth/login", {
                "email": "member@example.test", "password": "member-password-123",
            })["token"]
            member_hdr = {"Authorization": f"Bearer {member_tok}"}

            pre_keys = [
                call(port, "POST", "/api/virtual-keys", {
                    "team_id": team_rpm, "name": f"pre-{i}",
                }, 201, member_hdr)
                for i in range(6)
            ]
            # Send 1 request on each of the first 5 keys: all 5 succeed.
            for k in pre_keys[:5]:
                call(port, "POST", "/v1/chat/completions", {
                    "model": "chat", "messages": [{"role": "user", "content": "hi"}],
                }, 200, {"Authorization": f"Bearer {k['key']}"})
            # 6th request on the untouched 6th key must be rejected with 429!
            call(port, "POST", "/v1/chat/completions", {
                "model": "chat", "messages": [{"role": "user", "content": "hi"}],
            }, 429, {"Authorization": f"Bearer {pre_keys[5]['key']}"})
            # Creating a 7th key while window is exhausted also returns 429.
            call(port, "POST", "/api/virtual-keys", {
                "team_id": team_rpm, "name": "pre-6",
            }, 429, member_hdr)

        # Phase 2: restart gateway and verify all three fixes persist across restart!
        with start_gateway(binary, args) as (port, _):
            root_tok = call(port, "POST", "/api/auth/login", root_creds)["token"]
            root_hdr = {"Authorization": f"Bearer {root_tok}"}

            # Finding 1 persists: abort-key stays exhausted after restart.
            assert send_stream_and_abort(port, k_abort["key"], max_tokens=500) == 429
            keys_restarted = call(port, "GET", "/api/virtual-keys", None, 200, root_hdr)["keys"]
            abort_rec2 = next(k for k in keys_restarted if k["id"] == k_abort["id"])
            assert abort_rec2["total_tokens"] >= 750, abort_rec2

            # Finding 2 persists: neither invalidated admin invite can be redeemed after restart.
            for inv in (inv_demoted, inv_disabled):
                call(port, "POST", "/api/auth/accept-invite", {
                    "token": inv["token"], "password": "attacker-password-123",
                }, 410)

            # Finding 3 persists: untouched 6th key is still blocked within the same minute.
            call(port, "POST", "/v1/chat/completions", {
                "model": "chat", "messages": [{"role": "user", "content": "hi"}],
            }, 429, {"Authorization": f"Bearer {pre_keys[5]['key']}"})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True, type=Path)
    args = parser.parse_args()
    for driver in ("file", "sqlite"):
        check(args.binary, driver)
        print(f"ok: governance security checks ({driver})")


if __name__ == "__main__":
    main()
