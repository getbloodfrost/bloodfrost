#!/usr/bin/env python3
"""Clean-room end-to-end black-box integration tests for compiled Bloodfrost binaries."""

from __future__ import annotations

import argparse
import contextlib
import fcntl
from concurrent.futures import ThreadPoolExecutor
import json
import os
import select
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

LOCALHOST = ("127.0.0.1", 0)
TIMEOUT = 4.0
CHAT_LINE = b"POST /v1/chat/completions HTTP/1.1"
EMBED_LINE = b"POST /v1/embeddings HTTP/1.1"
SSE_HEAD = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
SSE_CHUNK_1 = b'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'
SSE_CHUNK_2 = b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'


def expect(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)


def read_persisted_state_text(state_dir: str | Path) -> str:
    root = Path(state_dir)
    db_path = root / "bloodfrost.db"
    if db_path.exists():
        with sqlite3.connect(str(db_path)) as conn:
            row = conn.execute("SELECT state_json FROM gateway_control_state WHERE id = 1").fetchone()
            expect(row is not None, f"missing gateway_control_state row in {db_path}")
            return str(row[0])
    return (root / "state.json").read_text(encoding="utf-8")


def write_persisted_state_text(state_dir: str | Path, payload: str) -> None:
    root = Path(state_dir)
    db_path = root / "bloodfrost.db"
    if db_path.exists():
        with sqlite3.connect(str(db_path)) as conn:
            conn.execute(
                "UPDATE gateway_control_state SET state_json = ?, version = version + 1 WHERE id = 1",
                (payload,),
            )
            conn.commit()
        return
    (root / "state.json").write_text(payload, encoding="utf-8")


def read_persisted_logs_text(state_dir: str | Path) -> str:
    root = Path(state_dir)
    db_path = root / "bloodfrost.db"
    if db_path.exists():
        with sqlite3.connect(str(db_path)) as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute("SELECT * FROM request_logs ORDER BY id ASC").fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["stream"] = bool(d["stream"])
                d["usage_known"] = bool(d["usage_known"])
                out.append(json.dumps(d))
            return "\n".join(out)
    return (root / "request_logs.jsonl").read_text(encoding="utf-8")


def recv_until(sock: socket.socket, marker: bytes, max_bytes: int = 262144) -> bytes:
    buf = b""
    while marker not in buf:
        chunk = sock.recv(8192)
        expect(bool(chunk), f"premature EOF waiting for {marker!r}")
        buf += chunk
        expect(len(buf) <= max_bytes, "response exceeded max buffer")
    return buf


def recv_all(sock: socket.socket, max_bytes: int = 2097152) -> bytes:
    buf = b""
    while True:
        chunk = sock.recv(8192)
        if not chunk:
            return buf
        buf += chunk
        expect(len(buf) <= max_bytes, "response exceeded max buffer")


def parse_http(raw: bytes) -> tuple[int, dict[str, str], bytes]:
    expect(b"\r\n\r\n" in raw, f"malformed HTTP reply: {raw[:96]!r}")
    head, body = raw.split(b"\r\n\r\n", 1)
    lines = head.split(b"\r\n")
    parts = lines[0].split(b" ", 2)
    expect(len(parts) >= 2 and parts[0] == b"HTTP/1.1", f"bad status line: {lines[0]!r}")
    headers: dict[str, str] = {}
    for line in lines[1:]:
        if b":" in line:
            k, v = line.split(b":", 1)
            headers[k.strip().lower().decode("latin-1")] = v.strip().decode("latin-1")
    return int(parts[1]), headers, body


def http_raw(
    port: int,
    method: str,
    path: str,
    body: dict | list | str | bytes | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    payload = b""
    if body is not None:
        if isinstance(body, (dict, list)):
            payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            payload = body.encode("utf-8")
        else:
            payload = body
    hdrs = {"Host": f"127.0.0.1:{port}", "Connection": "close"}
    if payload:
        hdrs["Content-Type"] = "application/json"
        hdrs["Content-Length"] = str(len(payload))
    elif method in ("POST", "PUT", "PATCH"):
        hdrs["Content-Length"] = "0"
    if headers:
        hdrs.update(headers)
    wire = (
        f"{method} {path} HTTP/1.1\r\n".encode("ascii")
        + "".join(f"{k}: {v}\r\n" for k, v in hdrs.items()).encode("latin-1")
        + b"\r\n"
        + payload
    )
    with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as sock:
        sock.settimeout(TIMEOUT)
        sock.sendall(wire)
        return parse_http(recv_all(sock))


def http_json(
    port: int,
    method: str,
    path: str,
    body: dict | list | str | bytes | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], object]:
    code, hdrs, raw = http_raw(port, method, path, body=body, headers=headers)
    if not raw.strip():
        return code, hdrs, None
    try:
        return code, hdrs, json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return code, hdrs, raw.decode("utf-8", errors="replace")


def read_upstream_request(
    peer: socket.socket,
    expected_line: bytes,
    expected_host: bytes,
    verify_sanitized: bool = True,
) -> bytes:
    head, payload = recv_until(peer, b"\r\n\r\n").split(b"\r\n\r\n", 1)
    lines = head.split(b"\r\n")
    expect(lines[0] == expected_line, f"wrong upstream request line: {lines[0]!r}")
    hdrs: dict[bytes, bytes] = {}
    for line in lines[1:]:
        k, v = line.split(b":", 1)
        lk = k.strip().lower()
        expect(lk not in hdrs, f"duplicate header {lk!r}")
        hdrs[lk] = v.strip()
    cl = int(hdrs[b"content-length"])
    expect(hdrs.get(b"host") == expected_host, f"wrong upstream Host: {hdrs.get(b'host')!r}")
    if verify_sanitized:
        expected = {
            b"host": expected_host,
            b"content-type": b"application/json",
            b"content-length": str(cl).encode("ascii"),
            b"connection": b"close",
        }
        expect(hdrs == expected, f"upstream headers not sanitized: {hdrs!r}")
    while len(payload) < cl:
        more = peer.recv(16384)
        expect(bool(more), "truncated upstream body")
        payload += more
    expect(len(payload) == cl, f"body length mismatch: {len(payload)} != {cl}")
    return payload


@contextlib.contextmanager
def start_gateway(binary: Path, args: list[str], env: dict[str, str] | None = None):
    proc = subprocess.Popen(
        [str(binary), *args],
        env={**os.environ, **env} if env else None,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        ready = select.select([proc.stdout], [], [], TIMEOUT)[0]
        if not ready:
            raise AssertionError("gateway did not advertise listen port")
        port = int(proc.stdout.readline(32).strip())
        yield port, proc
        expect(proc.poll() is None, f"gateway exited unexpectedly with code {proc.poll()}")
    finally:
        if proc.stdout:
            proc.stdout.close()
        if proc.poll() is None:
            proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
            raise
        finally:
            stderr = proc.stderr.read().decode(errors="replace")
            proc.stderr.close()
        stateful = "--state" in args or ("--config" in args and
                     json.loads(Path(args[args.index("--config") + 1]).read_text()).get("state_dir"))
        if stateful:
            expect(proc.returncode == 0, f"stateful shutdown failed: {proc.returncode} {stderr}")
        expect("Sanitizer:" not in stderr, f"sanitizer diagnostic: {stderr}")


def test_health_models_and_routing(binary: Path) -> None:
    with socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(16)
        up.settimeout(TIMEOUT)
        up_port = up.getsockname()[1]
        with start_gateway(binary, [str(up_port), "alpha/chat,embed-1"]) as (port, _):
            code, _, health = http_json(port, "GET", "/health")
            expect(code == 200 and health == {"status": "ok"}, f"bad /health: {code} {health!r}")

            code, _, models = http_json(port, "GET", "/v1/models")
            ids = [m["id"] for m in models.get("data", [])] if isinstance(models, dict) else []
            expect(code == 200 and ids == ["alpha/chat", "embed-1"], f"bad /v1/models: {code} {models!r}")
            for prefix in ("/openai", "/anthropic"):
                code, _, aliases = http_json(port, "GET", prefix + "/v1/models")
                expect(code == 200 and aliases == models, f"bad {prefix} models")
            expect(not select.select([up], [], [], 0.05)[0], "/health or /v1/models hit upstream")

            # Unknown model and wrong method rejected locally with 404
            c404, _, _ = http_json(port, "POST", "/v1/chat/completions", {"model": "unknown", "messages": []})
            expect(c404 == 404, f"unknown model expected 404, got {c404}")
            c_get, _, _ = http_raw(port, "GET", "/v1/chat/completions")
            expect(c_get == 404, f"GET chat expected 404, got {c_get}")
            expect(not select.select([up], [], [], 0.05)[0], "404 requests reached upstream")

            # Header sanitization + exact UTF-8 payload passthrough + embeddings
            for req_line, model in ((CHAT_LINE, "alpha/chat"), (EMBED_LINE, "embed-1")):
                body = json.dumps({"model": model, "input": "λ / frost"}, ensure_ascii=False).encode("utf-8")
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as client:
                    client.settimeout(TIMEOUT)
                    client.sendall(
                        req_line
                        + b"\r\nHost: client.test\r\nAuthorization: Bearer secret-strip\r\n"
                        + b"X-Internal: private\r\nX-Custom: drop-me\r\nContent-Length: "
                        + str(len(body)).encode("ascii")
                        + b"\r\n\r\n"
                        + body
                    )
                    expect(bool(select.select([up], [], [], TIMEOUT)[0]), "request did not reach upstream")
                    with up.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        got_body = read_upstream_request(peer, req_line, f"127.0.0.1:{up_port}".encode())
                        expect(got_body == body, "forwarded UTF-8 JSON bytes altered")
                        reply = b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}'
                        peer.sendall(reply)
                        peer.shutdown(socket.SHUT_WR)
                        expect(recv_all(client) == reply, "response bytes altered")


def test_streaming_framing_and_rst(binary: Path) -> None:
    with socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(16)
        up.settimeout(TIMEOUT)
        up_port = up.getsockname()[1]
        host = f"127.0.0.1:{up_port}".encode()

        with start_gateway(binary, [str(up_port), "stream/m"]) as (port, _):
            # 1. Incremental SSE streaming + 4 concurrent slow clients never block a 6th request
            slow_socks: list[socket.socket] = []
            try:
                body = json.dumps({"model": "stream/m", "stream": True, "messages": []}).encode()
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as sse_client:
                    sse_client.settimeout(TIMEOUT)
                    sse_client.sendall(
                        CHAT_LINE + b"\r\nHost: local\r\nContent-Length: " + str(len(body)).encode() + b"\r\n\r\n" + body
                    )
                    expect(bool(select.select([up], [], [], TIMEOUT)[0]), "SSE did not reach upstream")
                    with up.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        sent = read_upstream_request(peer, CHAT_LINE, host)
                        expect(json.loads(sent) == dict(json.loads(body), stream_options={"include_usage": True}),
                               f"stream usage not requested: {sent!r}")
                        peer.sendall(SSE_HEAD + SSE_CHUNK_1)
                        expect(recv_until(sse_client, SSE_CHUNK_1) == SSE_HEAD + SSE_CHUNK_1, "SSE chunk 1 buffered or altered")

                        for _ in range(4):
                            s = socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT)
                            s.sendall(CHAT_LINE + b"\r\nHost: partial-slow")
                            slow_socks.append(s)

                        # 6th request must still complete promptly
                        b6 = json.dumps({"model": "stream/m", "messages": []}).encode()
                        with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as fast:
                            fast.settimeout(2.0)
                            fast.sendall(CHAT_LINE + b"\r\nHost: local\r\nContent-Length: " + str(len(b6)).encode() + b"\r\n\r\n" + b6)
                            expect(bool(select.select([up], [], [], 2.0)[0]), "slow clients blocked 6th request")
                            with up.accept()[0] as p6:
                                p6.settimeout(2.0)
                                read_upstream_request(p6, CHAT_LINE, host)
                                r6 = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"
                                p6.sendall(r6)
                                p6.shutdown(socket.SHUT_WR)
                                expect(recv_all(fast) == r6, "6th client reply mismatch")

                        peer.sendall(SSE_CHUNK_2)
                        peer.shutdown(socket.SHUT_WR)
                        expect(recv_all(sse_client) == SSE_CHUNK_2, "SSE tail altered")
            finally:
                for s in slow_socks:
                    s.close()

            # 2. Exact Content-Length stops before trailing garbage bytes
            b_exact = json.dumps({"model": "stream/m", "messages": []}).encode()
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                c.settimeout(TIMEOUT)
                c.sendall(CHAT_LINE + b"\r\nHost: local\r\nContent-Length: " + str(len(b_exact)).encode() + b"\r\n\r\n" + b_exact)
                with up.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    read_upstream_request(peer, CHAT_LINE, host)
                    head = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\n"
                    peer.sendall(head + b"okTRAILING")
                    expect(recv_all(c) == head + b"ok", "forwarded trailing bytes past Content-Length")
                    expect(bool(select.select([peer], [], [], 1.5)[0]) and peer.recv(1) == b"", "upstream not closed after exact length")

            # 3. Idle upstream closes promptly on downstream TCP RST
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                c.settimeout(TIMEOUT)
                c.sendall(CHAT_LINE + b"\r\nHost: local\r\nContent-Length: " + str(len(b_exact)).encode() + b"\r\n\r\n" + b_exact)
                with up.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    read_upstream_request(peer, CHAT_LINE, host)
                    head = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5\r\n\r\n"
                    peer.sendall(head)
                    expect(recv_until(c, b"\r\n\r\n") == head, "headers not forwarded before RST")
                    c.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                    c.close()
                    ready = select.select([peer], [], [], 1.5)[0]
                    expect(bool(ready) and peer.recv(1) == b"", "idle upstream was not closed within 1.5s after RST")

            # 4. Chunked transfer encoding streams unbuffered and closes cleanly
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                c.settimeout(TIMEOUT)
                c.sendall(CHAT_LINE + b"\r\nHost: local\r\nContent-Length: " + str(len(b_exact)).encode() + b"\r\n\r\n" + b_exact)
                with up.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    read_upstream_request(peer, CHAT_LINE, host)
                    chunked = (
                        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"
                        b"5\r\nhello\r\n0\r\n\r\n"
                    )
                    peer.sendall(chunked[:12])
                    expect(recv_until(c, chunked[:12]) == chunked[:12], "buffered initial chunked bytes")
                    peer.sendall(chunked[12:])
                    expect(recv_all(c) == chunked[12:], "chunked tail altered")
                    expect(bool(select.select([peer], [], [], 1.5)[0]) and peer.recv(1) == b"", "chunked upstream stayed open")

    # 5. Offline upstream returns 502 Bad Gateway
    with socket.socket() as dead:
        dead.bind(LOCALHOST)
        dead_port = dead.getsockname()[1]
    with start_gateway(binary, [str(dead_port), "offline/m"]) as (port, _):
        c502, _, _ = http_json(port, "POST", "/v1/chat/completions", {"model": "offline/m", "messages": []})
        expect(c502 == 502, f"offline upstream expected 502, got {c502}")


def test_auth_rbac_keys_budgets_rewrite_and_admin(binary: Path) -> None:
    with socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(16)
        up.settimeout(TIMEOUT)
        up_port = up.getsockname()[1]
        host = f"127.0.0.1:{up_port}".encode()

        with socket.socket() as probe:
            probe.bind(LOCALHOST)
            fixed_port = probe.getsockname()[1]

        with tempfile.TemporaryDirectory(prefix="bf-state-") as state_dir:
            args = [
                "--listen",
                f"127.0.0.1:{fixed_port}",
                "--upstream",
                f"127.0.0.1:{up_port}",
                "--models",
                "public/chat=upstream-chat,plain-model",
                "--state",
                state_dir,
            ]
            with start_gateway(binary, args) as (port, _):
                expect(port == fixed_port, f"expected fixed port {fixed_port}, got {port}")

                # Embedded Admin Console v2 checks
                acode, ahdrs, abody = http_raw(port, "GET", "/admin")
                expect(acode == 200 and "text/html" in ahdrs.get("content-type", ""), f"bad /admin: {acode}")
                expect(int(ahdrs.get("content-length", "-1")) == len(abody), "Content-Length mismatch on /admin")
                atext = abody.decode("utf-8")
                expect("<script src=" not in atext.lower() and 'href="http://' not in atext.lower() and 'href="https://' not in atext.lower(), "external asset tag found in admin HTML")
                for endpoint in ("/api/auth/login", "/api/auth/change-password", "/api/virtual-keys", "/api/providers", "/api/governance/audit-logs"):
                    expect(endpoint in atext, f"admin console missing {endpoint}")

                # Bootstrap admin + duplicate 409 + Argon2id on disk + 24h session TTL
                cb, _, _ = http_json(port, "POST", "/api/auth/bootstrap", {"email": "admin@local", "password": "correct-horse-battery"})
                expect(cb in (200, 201), f"bootstrap failed: {cb}")
                cb2, _, _ = http_json(port, "POST", "/api/auth/bootstrap", {"email": "dup@local", "password": "pw"})
                expect(cb2 == 409, f"duplicate bootstrap expected 409, got {cb2}")
                cl, _, login = http_json(port, "POST", "/api/auth/login", {"email": "admin@local", "password": "correct-horse-battery"})
                expect(cl == 200 and isinstance(login, dict) and login.get("token"), f"login failed: {cl}")
                ah = {"Authorization": f"Bearer {login['token']}"}

                state_raw = read_persisted_state_text(state_dir)
                expect("correct-horse-battery" not in state_raw, "plaintext password written to persisted state")
                state = json.loads(state_raw)
                expect(state["users"][0]["password_hash"].startswith("argon2id$"), "missing argon2id$ prefix")
                expect(int(state["sessions"][0]["expires_at"]) > 0, "session missing expires_at TTL")

                # Users, teams, strict RBAC isolation
                _, _, bob = http_json(port, "POST", "/api/users", {"email": "bob@local", "password": "bob-password-1", "role": "member"}, ah)
                _, _, team_a = http_json(port, "POST", "/api/teams", {"name": "team-a", "allowed_models": ["public/chat"]}, ah)
                _, _, team_b = http_json(port, "POST", "/api/teams", {"name": "team-b", "allowed_models": ["plain-model"]}, ah)
                http_json(port, "POST", f"/api/teams/{team_b['id']}/members", {"user_id": bob["id"], "role": "member"}, ah)
                _, _, lb = http_json(port, "POST", "/api/auth/login", {"email": "bob@local", "password": "bob-password-1"})
                bob_h = {"Authorization": f"Bearer {lb['token']}"}

                # Bob cannot see team-a or audit logs
                _, _, b_teams = http_json(port, "GET", "/api/teams", headers=bob_h)
                expect([t["id"] for t in b_teams["teams"]] == [team_b["id"]], f"team leak to Bob: {b_teams!r}")
                ca_bob, _, _ = http_json(port, "GET", "/api/governance/audit-logs", headers=bob_h)
                expect(ca_bob == 403, f"member audit logs expected 403, got {ca_bob}")

                # Issue bfrost_ key with max_tokens=20 and rpm_limit=5
                ck, _, vk = http_json(
                    port,
                    "POST",
                    "/api/virtual-keys",
                    {"team_id": team_a["id"], "name": "k1", "max_tokens": 20, "rpm_limit": 5},
                    ah,
                )
                expect(ck in (200, 201) and str(vk["key"]).startswith("bfrost_"), f"bad virtual key: {ck} {vk!r}")

                # Missing auth -> 401; unexposed raw upstream model -> 404/403; >16 MiB -> 413
                expect(http_json(port, "POST", "/v1/chat/completions", {"model": "public/chat", "messages": []})[0] == 401, "missing auth expected 401")
                expect(
                    http_json(
                        port,
                        "POST",
                        "/v1/chat/completions",
                        {"model": "upstream-chat", "messages": []},
                        {"Authorization": f"Bearer {vk['key']}"},
                    )[0]
                    in (403, 404),
                    "raw upstream model should be denied",
                )
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c413:
                    c413.settimeout(TIMEOUT)
                    c413.sendall(
                        CHAT_LINE
                        + b"\r\nHost: local\r\nAuthorization: Bearer "
                        + vk["key"].encode()
                        + b"\r\nContent-Length: 16777217\r\n\r\n"
                    )
                    expect(parse_http(recv_all(c413))[0] == 413, ">16 MiB body expected 413")

                # Model alias rewrite (top-level only) + token accounting -> budget cap 429
                req_body = json.dumps(
                    {"model": "public/chat", "messages": [{"role": "user", "content": "keep public/chat verbatim"}]},
                    ensure_ascii=False,
                ).encode("utf-8")
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                    caller.settimeout(TIMEOUT)
                    caller.sendall(
                        CHAT_LINE
                        + b"\r\nHost: local\r\nAuthorization: Bearer "
                        + vk["key"].encode()
                        + b"\r\nContent-Type: application/json\r\nContent-Length: "
                        + str(len(req_body)).encode()
                        + b"\r\n\r\n"
                        + req_body
                    )
                    expect(bool(select.select([up], [], [], TIMEOUT)[0]), "rewritten request missing")
                    with up.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        got = json.loads(read_upstream_request(peer, CHAT_LINE, host).decode("utf-8"))
                        expect(got["model"] == "upstream-chat", f"model not rewritten: {got!r}")
                        expect(got["messages"][0]["content"] == "keep public/chat verbatim", "content mutated during rewrite")
                        payload = b'{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}'
                        reply = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + str(len(payload)).encode() + b"\r\nConnection: close\r\n\r\n" + payload
                        peer.sendall(reply)
                        peer.shutdown(socket.SHUT_WR)
                        expect(recv_all(caller) == reply, "reply altered")

                # Next call hits max_tokens=20 -> 429
                c429, _, _ = http_json(
                    port,
                    "POST",
                    "/v1/chat/completions",
                    {"model": "public/chat", "messages": []},
                    {"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c429 == 429, f"token budget exceeded expected 429, got {c429}")

                # Key rotation invalidates old key immediately; user disable blocks session
                old_key = vk["key"]
                cr, _, rot = http_json(port, "POST", f"/api/virtual-keys/{vk['id']}/rotate", headers=ah)
                expect(cr == 200 and rot["key"].startswith("bfrost_") and rot["key"] != old_key, f"rotate failed: {cr}")
                expect(
                    http_json(port, "POST", "/v1/chat/completions", {"model": "public/chat", "messages": []}, {"Authorization": f"Bearer {old_key}"})[0] == 401,
                    "old key still accepted after rotation",
                )
                expect(http_json(port, "PUT", f"/api/users/{bob['id']}/status", {"disabled": True}, ah)[0] == 200, "disable failed")
                expect(http_json(port, "GET", "/api/auth/me", headers=bob_h)[0] in (401, 403), "disabled user session still valid")

            # Restart with same --state dir and verify persistence
            with start_gateway(binary, args) as (port2, _):
                c_re, _, relogin = http_json(port2, "POST", "/api/auth/login", {"email": "admin@local", "password": "correct-horse-battery"})
                expect(c_re == 200 and relogin.get("token"), "admin re-login after restart failed")
                ca2, _, audit = http_json(port2, "GET", "/api/governance/audit-logs", headers={"Authorization": f"Bearer {relogin['token']}"})
                expect(ca2 == 200 and len(audit.get("logs", [])) >= 1, "audit logs lost after restart")


def test_multi_upstream_failover(binary: Path) -> None:
    with socket.socket() as probe:
        probe.bind(LOCALHOST)
        fixed_port = probe.getsockname()[1]
    with socket.socket() as primary, socket.socket() as backup:
        primary.bind(LOCALHOST)
        primary.listen(8)
        primary.settimeout(TIMEOUT)
        backup.bind(LOCALHOST)
        backup.listen(8)
        backup.settimeout(TIMEOUT)
        p1, p2 = primary.getsockname()[1], backup.getsockname()[1]

        with tempfile.TemporaryDirectory(prefix="bf-fo-") as td:
            cfg = Path(td) / "gateway.json"
            cfg.write_text(
                json.dumps(
                    {
                        "listen": f"127.0.0.1:{fixed_port}",
                        "upstreams": [
                            {"name": "primary", "addr": f"127.0.0.1:{p1}"},
                            {"name": "backup", "addr": f"127.0.0.1:{p2}"},
                        ],
                        "routes": [
                            {
                                "model": "chat/ha",
                                "targets": [
                                    {"upstream": "primary", "model": "prim-m"},
                                    {"upstream": "backup", "model": "back-m"},
                                ],
                            }
                        ],
                    }
                ),
                encoding="utf-8",
            )
            with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
                expect(port == fixed_port, "wrong port for --config")
                body = json.dumps({"model": "chat/ha", "stream": True, "messages": []}).encode()
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                    caller.settimeout(TIMEOUT)
                    caller.sendall(CHAT_LINE + b"\r\nHost: local\r\nContent-Length: " + str(len(body)).encode() + b"\r\n\r\n" + body)
                    expect(bool(select.select([primary], [], [], TIMEOUT)[0]), "primary never tried")
                    with primary.accept()[0] as peer1:
                        peer1.settimeout(TIMEOUT)
                        read_upstream_request(peer1, CHAT_LINE, f"127.0.0.1:{p1}".encode())
                        peer1.sendall(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbusy")
                        peer1.shutdown(socket.SHUT_WR)

                    expect(bool(select.select([backup], [], [], TIMEOUT)[0]), "503 failover never reached backup")
                    with backup.accept()[0] as peer2:
                        peer2.settimeout(TIMEOUT)
                        got = json.loads(read_upstream_request(peer2, CHAT_LINE, f"127.0.0.1:{p2}".encode()).decode("utf-8"))
                        expect(got["model"] == "back-m", f"backup received wrong model: {got!r}")
                        expect(got["stream_options"] == {"include_usage": True}, "backup stream usage not requested")
                        peer2.sendall(SSE_HEAD + SSE_CHUNK_1 + SSE_CHUNK_2)
                        peer2.shutdown(socket.SHUT_WR)
                        expect(recv_all(caller) == SSE_HEAD + SSE_CHUNK_1 + SSE_CHUNK_2, "failover SSE reply altered")


def test_invitations_and_signup_flow(binary: Path) -> None:
    with socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(16)
        up.settimeout(TIMEOUT)
        up_port = up.getsockname()[1]
        host = f"127.0.0.1:{up_port}".encode()

        with tempfile.TemporaryDirectory(prefix="bf-invite-state-") as state_dir:
            args = [
                "--upstream",
                f"127.0.0.1:{up_port}",
                "--models",
                "chat-mini,chat-pro",
                "--state",
                state_dir,
            ]
            with start_gateway(binary, args) as (port, _):
                # 1. SPA routes with query/invite path serve the embedded console
                for ui_path in ("/", "/admin", "/?invite=bfinv_demo", "/invite/bfinv_demo"):
                    ucode, uhdrs, ubody = http_raw(port, "GET", ui_path)
                    expect(ucode == 200 and "text/html" in uhdrs.get("content-type", ""), f"bad UI route {ui_path}: {ucode}")
                    expect(int(uhdrs.get("content-length", "-1")) == len(ubody), f"Content-Length mismatch on {ui_path}")

                # 2. Auth status before and after bootstrap; signup disabled by default
                cs0, _, st0 = http_json(port, "GET", "/api/auth/status")
                expect(cs0 == 200 and st0 == {"bootstrapped": False, "signup_enabled": False, "passkeys_enabled": True, "authenticated": False}, f"unexpected pre-bootstrap status: {cs0} {st0!r}")
                expect(http_json(port, "POST", "/api/auth/signup", {"email": "self@local", "password": "password123"})[0] == 403, "signup should be 403 when disabled")

                expect(http_json(port, "POST", "/api/auth/bootstrap", {"email": "admin@local", "password": "admin-password-1"})[0] == 201, "bootstrap failed")
                cs1, _, st1 = http_json(port, "GET", "/api/auth/status")
                expect(cs1 == 200 and st1 == {"bootstrapped": True, "signup_enabled": False, "passkeys_enabled": True, "authenticated": False}, f"unexpected post-bootstrap status: {cs1} {st1!r}")
                _, _, admin_login = http_json(port, "POST", "/api/auth/login", {"email": "admin@local", "password": "admin-password-1"})
                ah = {"Authorization": f"Bearer {admin_login['token']}"}

                # 3. Admin creates two teams and invites friend@local to both
                _, _, team_1 = http_json(port, "POST", "/api/teams", {"name": "friends", "allowed_models": ["chat-mini"]}, ah)
                _, _, team_2 = http_json(port, "POST", "/api/teams", {"name": "builders", "allowed_models": ["chat-pro"]}, ah)
                ci, _, inv = http_json(
                    port,
                    "POST",
                    "/api/invitations",
                    {"email": "friend@local", "role": "member", "team_ids": [team_1["id"], team_2["id"]], "expires_in_hours": 48},
                    ah,
                )
                expect(ci == 201 and str(inv.get("token", "")).startswith("bfinv_"), f"invite create failed: {ci} {inv!r}")
                expect(inv.get("invite_path") == f"/?invite={inv['token']}", f"unexpected invite_path: {inv!r}")

                # Raw invite token must never be persisted on disk or returned by GET /api/invitations
                state_text = read_persisted_state_text(state_dir)
                expect(inv["token"] not in state_text, "raw invite token leaked to persisted state")
                cl_inv, _, listed = http_json(port, "GET", "/api/invitations", headers=ah)
                expect(cl_inv == 200 and len(listed.get("invitations", [])) == 1, f"invite list failed: {cl_inv} {listed!r}")
                expect("token" not in listed["invitations"][0] and "token_hash" not in listed["invitations"][0], "invite list exposed token/hash")

                # 4. Safe unauthenticated lookup
                cg, _, lookup = http_json(port, "GET", f"/api/auth/invite?token={inv['token']}")
                expect(cg == 200 and lookup.get("email") == "friend@local" and lookup.get("team_names") == ["friends", "builders"], f"invite lookup failed: {cg} {lookup!r}")
                expect(http_json(port, "GET", "/api/auth/invite?token=bfinv_unknown")[0] == 404, "unknown invite expected 404")

                # 5. Friend accepts invite -> gets session immediately and joins both teams
                ca, _, accepted = http_json(port, "POST", "/api/auth/accept-invite", {"token": inv["token"], "password": "friend-secure-pw"})
                expect(ca == 201 and accepted.get("token") and accepted.get("user", {}).get("email") == "friend@local", f"accept-invite failed: {ca} {accepted!r}")
                fh = {"Authorization": f"Bearer {accepted['token']}"}

                # Reusing invite returns 410 Gone
                expect(http_json(port, "GET", f"/api/auth/invite?token={inv['token']}")[0] == 410, "used invite lookup expected 410")
                expect(http_json(port, "POST", "/api/auth/accept-invite", {"token": inv["token"], "password": "another-password"})[0] == 410, "used invite accept expected 410")

                # 6. Friend sees both assigned teams, creates bfrost_ key, cannot access admin APIs, and is isolated from admin keys
                _, _, f_teams = http_json(port, "GET", "/api/teams", headers=fh)
                expect({t["name"] for t in f_teams["teams"]} == {"friends", "builders"}, f"friend teams mismatch: {f_teams!r}")
                expect(http_json(port, "GET", "/api/users", headers=fh)[0] == 403, "friend accessed /api/users")
                expect(http_json(port, "GET", "/api/invitations", headers=fh)[0] == 403, "friend accessed /api/invitations")
                expect(http_json(port, "GET", "/api/governance/audit-logs", headers=fh)[0] == 403, "friend accessed audit logs")

                _, _, admin_key = http_json(port, "POST", "/api/virtual-keys", {"team_id": team_1["id"], "name": "admin-key"}, ah)
                ck_f, _, friend_key = http_json(port, "POST", "/api/virtual-keys", {"team_id": team_1["id"], "name": "friend-key"}, fh)
                expect(ck_f == 201 and str(friend_key.get("key", "")).startswith("bfrost_"), f"friend key create failed: {ck_f} {friend_key!r}")
                _, _, f_keys = http_json(port, "GET", "/api/virtual-keys", headers=fh)
                expect([k["name"] for k in f_keys["keys"]] == ["friend-key"], f"friend key isolation failed: {f_keys!r}")
                expect(http_json(port, "DELETE", f"/api/virtual-keys/{admin_key['id']}", headers=fh)[0] == 403, "friend revoked admin key")

                # Proxy call using friend's bfrost_ key records usage visible to friend
                req_body = json.dumps({"model": "chat-mini", "messages": [{"role": "user", "content": "hi"}]}).encode("utf-8")
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                    caller.settimeout(TIMEOUT)
                    caller.sendall(
                        CHAT_LINE
                        + b"\r\nHost: local\r\nAuthorization: Bearer "
                        + friend_key["key"].encode()
                        + b"\r\nContent-Type: application/json\r\nContent-Length: "
                        + str(len(req_body)).encode()
                        + b"\r\n\r\n"
                        + req_body
                    )
                    expect(bool(select.select([up], [], [], TIMEOUT)[0]), "friend request did not reach upstream")
                    with up.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        read_upstream_request(peer, CHAT_LINE, host)
                        payload = b'{"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":6,"total_tokens":10}}'
                        peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + str(len(payload)).encode() + b"\r\nConnection: close\r\n\r\n" + payload)
                        peer.shutdown(socket.SHUT_WR)
                        recv_all(caller)

                _, _, f_usage = http_json(port, "GET", "/api/governance/usage", headers=fh)
                expect(len(f_usage["usage"]) == 1 and f_usage["usage"][0]["total_tokens"] == 10, f"friend usage mismatch: {f_usage!r}")
                _, _, f_logs = http_json(port, "GET", "/api/governance/logs", headers=fh)
                expect(len(f_logs["logs"]) == 1 and f_logs["logs"][0]["model"] == "chat-mini", f"friend logs mismatch: {f_logs!r}")

                # 7. Revoked invitation returns 410 Gone
                _, _, inv2 = http_json(port, "POST", "/api/invitations", {"email": "revoked@local", "role": "member", "team_ids": [team_1["id"]]}, ah)
                expect(http_json(port, "DELETE", f"/api/invitations/{inv2['id']}", headers=ah)[0] == 200, "invite revoke failed")
                expect(http_json(port, "GET", f"/api/auth/invite?token={inv2['token']}")[0] == 410, "revoked invite lookup expected 410")
                expect(http_json(port, "POST", "/api/auth/accept-invite", {"token": inv2["token"], "password": "password123"})[0] == 410, "revoked invite accept expected 410")

        # 8. Optional self-serve signup enabled via config JSON with default_signup_team
        with tempfile.TemporaryDirectory(prefix="bf-signup-state-") as state_dir2:
            cfg = Path(state_dir2) / "gateway.json"
            cfg.write_text(
                json.dumps(
                    {
                        "listen": "127.0.0.1:0",
                        "state_dir": state_dir2,
                        "allow_signup": True,
                        "default_signup_team": "community",
                        "upstreams": [{"name": "u1", "addr": f"127.0.0.1:{up_port}"}],
                        "routes": [{"model": "chat-mini", "targets": [{"upstream": "u1", "model": "chat-mini"}]}],
                    }
                ),
                encoding="utf-8",
            )
            with start_gateway(binary, ["--config", str(cfg)]) as (port2, _):
                expect(http_json(port2, "POST", "/api/auth/bootstrap", {"email": "owner@local", "password": "owner-password-1"})[0] == 201, "signup test bootstrap failed")
                _, _, owner_login = http_json(port2, "POST", "/api/auth/login", {"email": "owner@local", "password": "owner-password-1"})
                oh = {"Authorization": f"Bearer {owner_login['token']}"}
                http_json(port2, "POST", "/api/teams", {"name": "community", "allowed_models": ["chat-mini"]}, oh)

                cs2, _, st2 = http_json(port2, "GET", "/api/auth/status")
                expect(cs2 == 200 and st2 == {"bootstrapped": True, "signup_enabled": True, "passkeys_enabled": True, "authenticated": False}, f"signup status mismatch: {cs2} {st2!r}")

                csign, _, signed = http_json(port2, "POST", "/api/auth/signup", {"email": "newcomer@local", "password": "newcomer-pass-1"})
                expect(csign == 201 and signed.get("token") and signed.get("user", {}).get("role") == "member", f"signup failed: {csign} {signed!r}")
                nh = {"Authorization": f"Bearer {signed['token']}"}
                _, _, n_teams = http_json(port2, "GET", "/api/teams", headers=nh)
                expect([t["name"] for t in n_teams["teams"]] == ["community"], f"signup default team join failed: {n_teams!r}")


def test_model_alias_analytics(binary: Path) -> None:
    for driver in ("file", "sqlite"):
        with tempfile.TemporaryDirectory() as td, socket.socket() as up:
            up.bind(LOCALHOST)
            up.listen(4)
            up.settimeout(TIMEOUT)
            addr = f"127.0.0.1:{up.getsockname()[1]}"
            cfg = Path(td) / "gateway.json"
            routes = [("local/chat", "chat"), ("chat", "chat"), ("other/chat", "different")]
            cfg.write_text(json.dumps({
                "state_dir": td, "storage": {"driver": driver},
                "upstreams": [{"name": "local", "addr": addr}],
                "routes": [{"model": name, "targets": [{"upstream": "local", "model": target}]}
                           for name, target in routes],
            }))
            with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
                creds = {"email": "admin@aliases.test", "password": "alias-password-123"}
                expect(http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201, "bootstrap failed")
                ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
                team = http_json(port, "POST", "/api/teams", {"name": "aliases", "allowed_models": [name for name, _ in routes]}, ah)[2]
                key = http_json(port, "POST", "/api/virtual-keys", {"name": "test", "team_id": team["id"]}, ah)[2]
                kh = {"Authorization": "Bearer " + key["key"]}
                with ThreadPoolExecutor(max_workers=1) as pool:
                    for name, target in routes:
                        call = pool.submit(http_json, port, "POST", "/v1/chat/completions", {"model": name}, kh)
                        with up.accept()[0] as peer:
                            request = json.loads(read_upstream_request(peer, CHAT_LINE, addr.encode()))
                            expect(request["model"] == target, "wrong target")
                            body = b'{"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}'
                            peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: " + str(len(body)).encode() + b"\r\n\r\n" + body)
                        expect(call.result()[0] == 200, "request failed")

                def get(path):
                    code, _, data = http_json(port, "GET", "/api/governance/" + path, headers=ah)
                    expect(code == 200, f"{driver} {path}: {code} {data}")
                    return data

                expect(get("timeseries?group_by=model")["summary"]["active_models"] == 3, "lost requested aliases")
                series = get("timeseries?group_by=model&model_view=canonical")
                expect(series["summary"]["active_models"] == 2, "model count split or overmerged")
                expect({m["model"]: m["total_tokens"] for m in series["by_model"]} == {"chat": 10, "other/chat": 5},
                       "incorrect grouped tokens")
                expect(len(series["grouped_series"]) == 2, "duplicate trend")
                for query in ("model=chat", "models=local%2Fchat", "model=local%2Fchat&models=chat"):
                    filtered = get("analytics?model_view=canonical&" + query)
                    expect(filtered["summary"]["requests"] == 2, "model filter omitted an alias")
                expect(get("logs?model=chat")["total_matched"] == 1, "exact log filter broadened")
                logs = get("logs?model=chat&model_view=canonical")
                expect({row["model"] for row in logs["logs"]} == {"chat", "local/chat"}, "lost raw log names")


def test_explicit_route_aliases(binary: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="bf-explicit-aliases-") as td, socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(8)
        up.settimeout(TIMEOUT)
        addr = f"127.0.0.1:{up.getsockname()[1]}"
        cfg = Path(td) / "gateway.json"
        cfg.write_text(json.dumps({
            "state_dir": td,
            "storage": {"driver": "sqlite"},
            "cache_max_entries": 16,
            "cache_default_enabled": True,
            "upstreams": [{"name": "local", "addr": addr}],
            "routes": [
                {
                    "model": "chat", "aliases": ["local/chat", "fast"],
                    "targets": [{"upstream": "local", "model": "upstream/chat"}],
                    "input_cost_per_1m_usd": 1, "output_cost_per_1m_usd": 2,
                },
                {"model": "other", "targets": [{"upstream": "local", "model": "upstream/other"}]},
            ],
        }))
        args = ["--config", str(cfg)]
        creds = {"email": "admin@explicit-aliases.test", "password": "explicit-alias-password-123"}

        def get(listen, headers, path):
            code, _, data = http_json(listen, "GET", "/api/governance/" + path, headers=headers)
            expect(code == 200, f"{path}: {code} {data!r}")
            return data

        def raw_identities(page):
            return sorted((row["model"], row["canonical_model"], row["status"]) for row in page["logs"])

        with start_gateway(binary, args) as (port, _):
            def api(method, path, body=None, headers=None, status=200):
                code, _, result = http_json(port, method, path, body, headers)
                expect(code == status, f"{method} {path}: expected {status}, got {code} {result!r}")
                return result

            api("POST", "/api/auth/bootstrap", creds, status=201)
            ah = {"Authorization": "Bearer " + api("POST", "/api/auth/login", creds)["token"]}

            models = api("GET", "/v1/models")
            expect([model["id"] for model in models["data"]] == ["chat", "other"],
                   f"explicit aliases leaked into /v1/models: {models!r}")
            providers = api("GET", "/api/providers", headers=ah)
            chat_route = next(route for route in providers["routes"] if route["model"] == "chat")
            expect(chat_route["aliases"] == ["local/chat", "fast"], f"provider route lost aliases: {chat_route!r}")
            expect((chat_route["input_cost_per_1m_usd"], chat_route["output_cost_per_1m_usd"]) == (1, 2),
                   f"provider route lost pricing: {chat_route!r}")

            team = api("POST", "/api/teams", {"name": "explicit", "allowed_models": ["fast"]}, ah, 201)
            expect(team["allowed_models"] == ["fast"], f"team grant changed: {team!r}")
            key = api("POST", "/api/virtual-keys", {
                "name": "restricted", "team_id": team["id"], "allowed_models": ["chat", "local/chat"],
            }, ah, 201)
            kh = {"Authorization": "Bearer " + key["key"]}
            key_record = next(row for row in api("GET", "/api/virtual-keys", headers=ah)["keys"]
                              if row["id"] == key["id"])
            expect(key_record["allowed_models"] == ["chat", "local/chat"],
                   f"key grant changed: {key_record!r}")

            upstream_reply = {"usage": {"prompt_tokens": 1000, "completion_tokens": 500, "total_tokens": 1500}}
            reply_body = json.dumps(upstream_reply, separators=(",", ":")).encode()
            first_payload = {
                "model": "local/chat", "temperature": 0,
                "messages": [{"role": "user", "content": "deterministic"}],
            }
            with ThreadPoolExecutor(max_workers=1) as pool:
                first_call = pool.submit(http_json, port, "POST", "/v1/chat/completions", first_payload, kh)
                with up.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    forwarded = json.loads(read_upstream_request(peer, CHAT_LINE, addr.encode()))
                    expect(forwarded["model"] == "upstream/chat", f"wrong upstream model: {forwarded!r}")
                    peer.sendall(
                        b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                        + str(len(reply_body)).encode() + b"\r\nConnection: close\r\n\r\n" + reply_body
                    )
                    peer.shutdown(socket.SHUT_WR)
                first_code, first_headers, first_body = first_call.result(timeout=TIMEOUT)
            expect(first_code == 200, f"paid alias request failed: {first_code} {first_body!r}")
            expect(first_headers.get("x-bloodfrost-cache") == "MISS", "first request was not a cache miss")
            expect(first_body == upstream_reply, f"upstream tokens changed: {first_body!r}")

            second_code, second_headers, second_body = http_json(
                port, "POST", "/v1/chat/completions", dict(first_payload, model="fast"), kh,
            )
            expect(not select.select([up], [], [], 0)[0], "different alias did not share the cache entry")
            expect(second_code == 200 and second_headers.get("x-bloodfrost-cache") == "HIT",
                   f"cross-alias request was not a cache hit: {second_code} {second_headers!r}")
            expect(second_body == first_body, "cache hit changed the deterministic response")

            denied_code, _, denied_body = http_json(
                port, "POST", "/v1/chat/completions", dict(first_payload, model="other"), kh,
            )
            expect(not select.select([up], [], [], 0)[0], "independent route reached the upstream")
            expect(denied_code == 403 and denied_body.get("error", {}).get("type") == "model_not_allowed",
                   f"independent route was not denied: {denied_code} {denied_body!r}")

            # A cached response still requires both grants. Revoke one at a time.
            for path, grants in ((f"/api/virtual-keys/{key['id']}", ["chat", "local/chat"]),
                                 (f"/api/teams/{team['id']}", ["fast"])):
                api("PATCH", path, {"allowed_models": ["other"]}, ah)
                blocked = api("POST", "/v1/chat/completions", dict(first_payload, model="fast"), kh, 403)
                expect(blocked["error"]["type"] == "model_not_allowed", "alias bypassed a restricted grant")
                api("PATCH", path, {"allowed_models": grants}, ah)
            expect(not select.select([up], [], [], 0)[0], "blocked aliases reached the upstream")

            expected_identities = sorted([
                ("local/chat", "chat", 200), ("fast", "chat", 200), ("other", "other", 403),
                ("fast", "chat", 403), ("fast", "chat", 403),
            ])
            page = get(port, ah, "logs?limit=10")
            expect(page["total_retained"] == 5 and raw_identities(page) == expected_identities,
                   f"raw log identities were not retained: {page!r}")
            rows = {(row["model"], row["canonical_model"]): row for row in page["logs"] if row["status"] == 200}
            paid = rows[("local/chat", "chat")]
            expect((paid["prompt_tokens"], paid["completion_tokens"], paid["total_tokens"]) == (1000, 500, 1500),
                   f"paid usage was not exact: {paid!r}")
            expect(paid["cost_microusd"] == 2000, f"paid cost was not 2000 micro-USD: {paid!r}")
            cached = rows[("fast", "chat")]
            expect(cached["cache_status"] == "hit" and cached["cost_microusd"] == 0,
                   f"cache hit was charged or mislabeled: {cached!r}")

            canonical = get(port, ah, "analytics?model_view=canonical&model=chat&group_by=model")
            expect(canonical["summary"]["requests"] == 4, f"canonical analytics did not combine aliases: {canonical!r}")
            expect(canonical["summary"]["cost_microusd"] == 2000, f"canonical cost mismatch: {canonical!r}")
            expect(abs(canonical["summary"]["cost_usd"] - 0.002) < 1e-9, f"canonical USD cost mismatch: {canonical!r}")
            expect({row["model"] for row in canonical["by_model"]} == {"chat"},
                   f"canonical analytics split model dimensions: {canonical!r}")

            route_page = get(port, ah, "logs?model_view=route&model=local%2Fchat")
            expect(route_page["total_matched"] == 4, f"route view rejected an alias: {route_page!r}")
            expect({row["model"] for row in route_page["logs"]} == {"local/chat", "fast"},
                   f"route view lost raw aliases: {route_page!r}")

        with start_gateway(binary, args) as (port, _):
            login_code, _, login = http_json(port, "POST", "/api/auth/login", creds)
            expect(login_code == 200 and login.get("token"), "fresh admin login after restart failed")
            ah = {"Authorization": "Bearer " + login["token"]}
            persisted = get(port, ah, "logs?limit=10")
            expect(persisted["total_retained"] == 5 and raw_identities(persisted) == expected_identities,
                   f"logs did not persist after restart: {persisted!r}")
            canonical = get(port, ah, "analytics?model_view=canonical&model=chat&group_by=model")
            expect(canonical["summary"]["requests"] == 4 and canonical["summary"]["cost_microusd"] == 2000,
                   f"canonical analytics did not persist after restart: {canonical!r}")


def test_console_v2(binary: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="bf-v2-") as td, socket.socket() as up, socket.socket() as dead:
        up.bind(LOCALHOST)
        up.listen(8)
        up.settimeout(TIMEOUT)
        dead.bind(LOCALHOST)
        addr = f"127.0.0.1:{up.getsockname()[1]}"
        cfg = Path(td) / "gateway.json"
        cfg.write_text(json.dumps({
            "state_dir": td, "zero_log": True, "cache_max_entries": 10, "cache_default_enabled": True,
            "upstreams": [{"name": "down", "addr": f"127.0.0.1:{dead.getsockname()[1]}"},
                          {"name": "local", "addr": addr, "api_key_env": "BF_TEST_UNSET_ENV"}],
            "routes": [{"model": "chat", "targets": [{"upstream": n, "model": "resolved"} for n in ("down", "local")]},
                       {"model": "other", "targets": [{"upstream": "local", "model": "other"}]}],
            "mcp_servers": [{"name": "docs", "addr": addr}],
        }))
        with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
            def api(method, path, body=None, headers=None, status=200):
                code, _, result = http_json(port, method, path, body, headers)
                expect(code == status, f"{method} {path}: expected {status}, got {code} {result!r}")
                return result

            creds = {"email": "owner@local", "password": "test-password-1"}
            code, headers, admin = http_json(port, "POST", "/api/auth/bootstrap", creds)
            expect(code == 201 and "HttpOnly; SameSite=Lax; Max-Age=86400" in headers.get("set-cookie", ""), "missing bootstrap cookie")
            cookie = {"Cookie": headers["set-cookie"].split(";")[0]}
            expect(api("GET", "/api/auth/me", headers=cookie)["id"] == admin["id"], "wrong cookie identity")
            for path in ("/api/providers/health", "/api/playground/chat", "/api/auth/logout"):
                api("POST", path, {}, dict(cookie, Origin="https://other.invalid"), 403)
            api("POST", "/api/auth/passkey/register/options", {}, dict(cookie, Origin=f"http://127.0.0.1:{port}"))
            api("POST", "/api/auth/passkey/login/options")
            ah = {"Authorization": "Bearer " + api("POST", "/api/auth/login", creds)["token"]}
            err = api("PUT", f"/api/users/{admin['id']}/status", {"disabled": True}, ah, 409)
            expect(err["error"]["type"] == "last_admin", "missing lockout error")
            creds["email"] = "friend@local"
            user = api("POST", "/api/users", dict(creds, role="member"), ah, 201)
            mh = {"Authorization": "Bearer " + api("POST", "/api/auth/login", creds)["token"]}
            team = api("POST", "/api/teams", {"name": "team", "allowed_models": ["chat", "other", "mcp:docs"]}, ah, 201)
            api("POST", f"/api/teams/{team['id']}/members", {"user_id": user["id"], "role": "member"}, ah, 201)
            key = api("POST", "/api/virtual-keys", {"team_id": team["id"], "name": "mine"}, mh, 201)
            kid = key["id"]
            kh = {"Authorization": "Bearer " + key["key"]}
            patch = f"/api/virtual-keys/{kid}"
            api("PATCH", patch, {"max_requests": 1}, mh, 403)
            edited = api("PATCH", patch, {"allowed_models": ["chat", "mcp:docs"], "rpm_limit": 30}, ah)
            expect(edited["key_prefix"] == key["key"][:13] and "secret_hash" not in edited, "bad key projection")
            providers = api("GET", "/api/providers", headers=mh)
            expect(addr not in str(providers) and not providers["upstreams"][1]["auth_configured"], "provider leak")
            expect(providers["upstreams"][1]["auth_declared"] and providers["zero_log"], "missing provider flags")
            api("POST", "/api/providers/health", {}, mh, 403)
            api("POST", "/api/providers/health", {"upstream": addr}, ah, 400)
            checks = api("POST", "/api/providers/health", {}, ah)
            expect([c["status"] for c in checks] == ["unreachable", "reachable"], "health statuses incorrect")
            up.accept()[0].close()

            path = "/api/playground/chat"
            payload = {"key_id": kid, "model": "chat", "messages": [{"role": "user", "content": "private-prompt"}],
                       "temperature": 0, "max_tokens": 10}
            api("POST", path, payload, kh, 401)
            api("POST", path, payload, ah, 403)
            api("POST", path, dict(payload, model="other"), mh, 403)
            api("POST", path, dict(payload, model="unknown"), mh, 404)

            def send_request(route, headers, data):
                body = json.dumps(data).encode()
                caller = socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT)
                caller.sendall((f"POST {route} HTTP/1.1\r\nHost: local\r\nAuthorization: {headers['Authorization']}\r\n"
                                f"Content-Length: {len(body)}\r\n\r\n").encode() + body)
                return caller

            for stream in (False, True):
                with send_request(path, mh, dict(payload, stream=stream)) as caller, up.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    request = json.loads(read_upstream_request(peer, CHAT_LINE, addr.encode()))
                    wanted = dict({k: v for k, v in payload.items() if k != "key_id"}, model="resolved", stream=stream)
                    if stream:
                        wanted["stream_options"] = {"include_usage": True}
                    expect(request == wanted, "playground forwarded the wrong fields")
                    if stream:
                        peer.sendall(SSE_HEAD + SSE_CHUNK_1)
                        expect(recv_until(caller, b"\n\n") == SSE_HEAD + SSE_CHUNK_1, "playground buffered SSE")
                        tail = (b'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":null}\n\n'
                                b'data: {"choices":[],"usage":{"prompt_tokens":18,"completion_tokens":42,"total_tokens":60}}\n\n'
                                b'data: [DONE]\n\n')
                        peer.sendall(tail)
                        peer.shutdown(socket.SHUT_WR)
                        expect(recv_all(caller) == tail, "playground altered SSE")
                    else:
                        reply = b'{"content":"private-reply","usage":{"prompt_tokens":4,"completion_tokens":6,"total_tokens":10}}'
                        peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                     str(len(reply)).encode() + b"\r\n\r\n" + reply)
                        peer.shutdown(socket.SHUT_WR)
                        expect(parse_http(recv_all(caller))[2] == reply, "playground JSON altered")
            cached = api("POST", path, dict(payload, stream=False), mh)
            expect(cached["content"] == "private-reply", "missing cache hit")
            logs = api("GET", "/api/governance/logs?limit=2", headers=mh)
            expect(logs["total_matched"] == logs["total_retained"] == 4 and logs["has_more"], "bad log totals")
            hit, streamed = logs["logs"]
            expect(hit["cache_status"] == "hit" and hit["attempts"] == 0, "incorrect cache attribution")
            expect((hit["upstream"], hit["upstream_model"], hit["provider"]) == ("local", "resolved", "openai_compat"),
                   "cache hit lost original target after failover")
            expect(streamed["endpoint"] == path and streamed["stream"] and streamed["usage_known"], "bad SSE metadata")
            expect((streamed["prompt_tokens"], streamed["completion_tokens"], streamed["total_tokens"]) == (18, 42, 60),
                   "streamed tokens not logged")
            expect(streamed["upstream"] == "local" and streamed["upstream_model"] == "resolved" and
                   streamed["attempts"] == 2 and streamed["failovers"] == 1, "incorrect failover metadata")
            expect(api("GET", f"/api/governance/logs/{streamed['id']}", headers=mh) == streamed, "bad log detail")
            page = api("GET", f"/api/governance/logs?before_id={logs['next_before_id']}", headers=mh)
            expect([log["status"] for log in page["logs"]] == [200, 403], "incorrect second page")
            expect(page["logs"][0]["cache_status"] == "miss", "missing cache miss")
            usage = api("GET", "/api/governance/usage", headers=mh)["usage"][0]
            expect(usage["total_tokens"] == 70 and usage["rpm_used"] == 3 and usage["last_used_at"], "incorrect usage")
            series = api("GET", "/api/governance/timeseries?window=7d&model=chat", headers=mh)
            expect(len(series["buckets"]) == 28 and series["summary"]["total_tokens"] == 70, "bad series")
            audit = api("GET", "/api/governance/audit-logs?limit=1&action=key.update&search=mine", headers=ah)
            expect(audit["total_matched"] == 1 and audit["audit_logs"][0]["target_label"] == "mine", "bad audit filter")

            messages = dict(model="chat", messages=payload["messages"], max_tokens=64, stream=True)
            with send_request("/v1/messages", kh, messages) as caller, up.accept()[0] as peer:
                peer.settimeout(TIMEOUT)
                request = json.loads(read_upstream_request(peer, CHAT_LINE, addr.encode()))
                expect(request.get("stream_options") == {"include_usage": True}, "translated stream omitted usage")
                peer.sendall(SSE_HEAD + SSE_CHUNK_1)
                first = recv_until(caller, b"event: content_block_delta")
                expect(b"event: message_start" in first, "translated stream buffered")
                peer.sendall(tail)
                peer.shutdown(socket.SHUT_WR)
                translated = first + recv_all(caller)
                expect(b'event: message_stop' in translated and b'"input_tokens":18' in translated
                       and b'"output_tokens":42' in translated, "translated usage missing")
            logged = api("GET", "/api/governance/logs?limit=1", headers=mh)["logs"][0]
            assert logged["endpoint"] == "/v1/messages" and logged["usage_known"]
            assert (logged["prompt_tokens"], logged["completion_tokens"], logged["total_tokens"]) == (18, 42, 60)

            rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "docs__search", "arguments": {}}}
            for status in (503, 200):
                with send_request("/mcp", kh, rpc) as caller, up.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    read_upstream_request(peer, b"POST /mcp HTTP/1.1", addr.encode(), False)
                    reply = b'{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"private-error"}}'
                    peer.sendall(f"HTTP/1.1 {status} Result\r\nContent-Length: {len(reply)}\r\n\r\n".encode() + reply)
                    peer.shutdown(socket.SHUT_WR)
                    expect("error" in json.loads(parse_http(recv_all(caller))[2]), "MCP error not relayed")
                log = api("GET", "/api/governance/logs?limit=1", headers=mh)["logs"][0]
                expect(log["status"] == status and log["outcome"] == "upstream_error" and log["error_code"], "bad MCP log")
            api("PATCH", patch, {"expires_at": 1}, ah)
            expect(api("POST", path, payload, mh, 401)["error"]["type"] == "key_expired", "expiry not enforced")
            api("POST", "/mcp", rpc, kh, 401)
            api("PATCH", patch, {"expires_at": 0}, ah)
            api("PUT", f"/api/users/{user['id']}/status", {"disabled": True}, ah)
            api("POST", "/v1/chat/completions", {"model": "chat"}, kh, 401)
            api("POST", "/mcp", rpc, kh, 401)
            api("DELETE", patch, headers=ah)
            api("POST", patch + "/rotate", {}, ah, 409)
        state = read_persisted_state_text(td)
        journal = read_persisted_logs_text(td)
        for secret in ("private-prompt", "private-reply", "private-error", key["key"]):
            expect(secret not in state and secret not in journal, "sensitive data in storage")
        stored = [json.loads(line) for line in journal.splitlines()]
        assert logged in stored and json.loads(state)["keys"][0]["total_tokens"] == 130
        with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
            assert api("GET", f"/api/governance/logs/{logged['id']}", headers=ah) == logged
            assert api("GET", "/api/governance/usage", headers=ah)["usage"][0]["total_tokens"] == 130


def test_hardening(binary: Path) -> None:
    from http.client import HTTPConnection
    from http.cookies import SimpleCookie

    with tempfile.TemporaryDirectory() as td, start_gateway(
        binary, ["--upstream", "127.0.0.1:1", "--models", "chat", "--state", td]
    ) as (port, _):
        admin = {"email": "admin@test", "password": "test-password"}
        member = dict(admin, email="member@test")
        start = "/api/auth/impersonate"
        stop = start + "/stop"
        keys = "/api/virtual-keys"
        options = "/api/auth/passkey/login/options"

        def call(method, path, body=None, headers=None, status=200, error=None):
            code, _, data = http_json(port, method, path, body, headers)
            expect(code == status, f"{method} {path} expected {status}, got {code} {data}")
            if error:
                expect(data["error"]["type"] == error, f"expected {error}, got {data}")
            return data

        def login(creds):
            return {"Authorization": "Bearer " + call("POST", "/api/auth/login", creds)["token"]}

        def switch(path, cookies, status=200):
            conn = HTTPConnection("127.0.0.1", port, timeout=TIMEOUT)
            conn.request("POST", path, json.dumps({"user_id": uid}), cookies)
            res = conn.getresponse()
            body = json.loads(res.read())
            expect(res.status == status and "token" not in body, f"switch failed {res.status} {body}")
            jar = SimpleCookie()
            for header, value in res.getheaders():
                if header.lower() == "set-cookie":
                    jar.load(value)
                    assert "HttpOnly; SameSite=Lax" in value and "; Secure" in value
            conn.close()
            assert set(jar) == {"bf_session", "bf_admin_session"}
            return jar

        def browser(token, original=""):
            return {"Cookie": f"bf_session={token}; bf_admin_session={original}",
                    "Content-Type": "application/json", "Origin": f"https://127.0.0.1:{port}",
                    "X-Forwarded-Proto": "https"}

        aid = call("POST", "/api/auth/bootstrap", admin, status=201)["id"]
        ah = login(admin)
        token = ah["Authorization"].split()[1]
        uid = call("POST", "/api/users", dict(member, role="member"), ah, 201)["id"]
        mh = login(member)
        role = f"/api/users/{uid}/role"
        assert not call("GET", "/api/auth/status")["authenticated"]
        assert call("GET", "/api/auth/status", headers=ah)["authenticated"]
        assert not call("GET", "/api/auth/me", headers=ah)["impersonating"]
        hc_ok = subprocess.run([str(binary), "healthcheck", f"127.0.0.1:{port}"], capture_output=True, text=True)
        assert hc_ok.returncode == 0, f"healthcheck failed: {hc_ok.stderr}"
        hc_bad = subprocess.run([str(binary), "healthcheck", "127.0.0.1:1"], capture_output=True, text=True)
        assert hc_bad.returncode == 1, "expected healthcheck on closed port to exit 1"
        call("GET", "/api/system/info", status=401)
        call("GET", "/api/system/info", headers=mh, status=403)
        sys_info = call("GET", "/api/system/info", headers=ah)
        cli_ver = subprocess.run([str(binary), "--version"], check=True, capture_output=True, text=True).stdout.strip()
        assert cli_ver == f"bloodfrost {sys_info['version']} ({sys_info['short_commit']})", (cli_ver, sys_info)
        assert sys_info["display"].endswith(f"({sys_info['short_commit']})") and sys_info["channel"]
        call("PUT", f"/api/users/{aid}/role", {"role": "member"}, ah, 409, "last_admin")
        call("PUT", role, {"role": "admin"}, mh, 403)
        call("PUT", role, {"role": "other"}, ah, 400)
        call("POST", start, {"user_id": aid}, ah, 400)
        call("POST", start, {"user_id": 9999}, ah, 404)
        call("POST", start, {"user_id": uid}, mh, 403)
        call("POST", start, {"user_id": uid}, {"Cookie": f"bf_session={token}"}, 403, "csrf_rejected")
        call("PUT", role, {"role": "admin"}, ah)
        call("POST", start, {"user_id": uid}, ah, 403, "cannot_impersonate_admin")
        call("PUT", role, {"role": "member"}, ah)
        call("PUT", f"/api/users/{uid}/status", {"disabled": True}, ah)
        call("POST", start, {"user_id": uid}, ah, 409, "user_disabled")
        assert not call("GET", "/api/auth/status", headers=mh)["authenticated"]
        for email in (member["email"], admin["email"], "unknown@test"):
            opt = call("POST", options, {"email": email})
            assert opt["allowCredentials"] == [] and opt["userVerification"] == "required"
        call("PUT", f"/api/users/{uid}/status", {"disabled": False}, ah)
        # Disabling revokes sessions for good. Re-enabling must not revive them.
        call("GET", "/api/auth/me", headers=mh, status=401)
        assert not call("GET", "/api/auth/status", headers=mh)["authenticated"]
        mh = login(member)
        jar = switch(start, browser(token))
        assert jar["bf_session"]["max-age"] == "1800" and jar["bf_admin_session"].value == token
        ih = browser(jar["bf_session"].value, token)
        me = call("GET", "/api/auth/me", headers=ih)
        assert me["id"] == uid and me["impersonating"] and me["impersonated_by"] == {"id": aid, "email": admin["email"]}
        call("GET", "/api/users", headers=ih, status=403)
        call("GET", "/api/system/info", headers=ih, status=403)
        for method, path in [("POST", start), ("POST", "/api/auth/change-password"), ("PUT", role),
                             ("POST", "/api/auth/passkey/register/options"), ("POST", "/api/auth/passkey/register/verify"),
                             ("PATCH", "/api/auth/passkeys/1"), ("DELETE", "/api/auth/passkeys/1")]:
            call(method, path, {}, ih, 403, "forbidden_during_impersonation")
        restored = switch(stop, ih)
        assert restored["bf_session"].value == token and restored["bf_admin_session"]["max-age"] == "0"
        call("GET", "/api/auth/me", headers=ih, status=401)
        jar = switch(start, browser(token))
        cleared = switch("/api/auth/logout", browser(jar["bf_session"].value, token))
        assert all(c["max-age"] == "0" for c in cleared.values())
        # Logout revokes the child and the administrator session behind it.
        call("GET", "/api/auth/me", headers=browser(jar["bf_session"].value, token), status=401)
        call("GET", "/api/auth/me", headers=ah, status=401)
        ah = login(admin)
        token = ah["Authorization"].split()[1]
        jar = switch(start, browser(token))
        second = login(admin)
        call("POST", "/api/auth/change-password", {"current_password": admin["password"], "new_password": "updated-password"}, second)
        call("GET", "/api/auth/me", headers=ah, status=401)
        assert call("GET", "/api/auth/me", headers=second)["id"] == aid
        cleared = switch(stop, browser(jar["bf_session"].value, token), 401)
        assert all(c["max-age"] == "0" for c in cleared.values())
        ah = second
        policy = dict(members_can_create_keys=True, max_keys_per_member=1, default_key_max_requests=5,
                      default_key_max_tokens=50, default_key_rpm_limit=3)
        team = call("POST", "/api/teams", dict(policy, name="test", allowed_models=["chat"]), ah, 201)
        assert policy.items() <= team.items()
        path = f"/api/teams/{team['id']}"
        call("POST", path + "/members", {"user_id": uid, "role": "member"}, ah, 201)
        call("DELETE", path, headers=mh, status=403)
        call("PATCH", path, {"max_keys_per_member": 0}, mh, 403)
        spec = {"name": "mine", "team_id": team["id"]}
        for field in ("max_requests", "max_tokens", "rpm_limit"):
            call("POST", keys, dict(spec, **{field: 99}), mh, 403, "limit_exceeds_team_policy")
        with ThreadPoolExecutor(max_workers=4) as pool:
            attempts = list(pool.map(lambda _: http_json(port, "POST", keys, dict(spec, rpm_limit=2), mh), range(4)))
        assert sorted(code for code, _, _ in attempts) == [201, 409, 409, 409]
        key = next(body for code, _, body in attempts if code == 201)
        saved = call("GET", keys, headers=mh)["keys"][0]
        assert (saved["max_requests"], saved["max_tokens"], saved["rpm_limit"]) == (5, 50, 2)
        call("POST", keys, spec, mh, 409, "key_limit_reached")
        call("DELETE", path, headers=ah, status=409, error="team_has_active_keys")
        call("DELETE", f"{keys}/{key['id']}", headers=mh)
        updated = call("PATCH", path, {"members_can_create_keys": False}, ah)
        assert updated["allowed_models"] == ["chat"] and updated["max_keys_per_member"] == 1
        call("POST", keys, spec, mh, 403, "member_key_creation_disabled")
        call("POST", path + "/members", {"user_id": uid, "role": "admin"}, ah)
        for actor in (mh, ah):
            kid = call("POST", keys, dict(spec, max_requests=100), actor, 201)["id"]
            call("DELETE", f"{keys}/{kid}", headers=actor)
        call("POST", "/api/invitations", {"email": "invite@test", "role": "member", "team_ids": [team["id"]]}, ah, 201)
        call("DELETE", path, headers=ah)
        assert not call("GET", "/api/teams", headers=ah)["teams"]
        state = json.loads(read_persisted_state_text(td))
        assert state["invitations"][0]["team_ids"] == []
        audit = {row["action"]: row for row in state["audit_logs"]}
        assert "team.delete" in audit
        assert sum(row["action"] == "auth.impersonate_stop" for row in state["audit_logs"]) == 3
        for action in ("auth.impersonate_start", "auth.impersonate_stop", "user.role_update"):
            assert audit[action]["actor"] == admin["email"] and audit[action]["target_label"] == member["email"]
        for _ in range(597):
            call("POST", options, {})
        call("POST", options, {}, status=429)
        assert login(member)
        registration = call("POST", "/api/auth/passkey/register/options", {}, mh)
        assert registration["authenticatorSelection"]["userVerification"] == "required"
        # Failed logins lock one address, not the gateway. Unknown addresses look the same.
        for email in (member["email"], "unknown@test"):
            bad = {"email": email, "password": "wrong-password"}
            for _ in range(10):
                call("POST", "/api/auth/login", bad, status=401)
            call("POST", "/api/auth/login", dict(bad, email=email.upper()), status=429, error="rate_limited")
        call("POST", "/api/auth/login", member, status=429)
        assert login(dict(admin, password="updated-password"))
        rows = json.loads(read_persisted_state_text(td))["audit_logs"]
        assert sum(row["action"] == "auth.login_rate_limited" for row in rows) == 2


def test_request_framing(binary: Path) -> None:
    """Ambiguous framing must be refused before any routing."""
    line = b"POST /v1/chat/completions HTTP/1.1\r\nHost: local\r\n"
    cases = [
        (b"Content-Length: 2\nX-Test: 1\r\n", 400), (b"X-Test: a\rb\r\n", 400),
        (b"X-Test: a\r\n folded\r\n", 400), (b"Content-Length : 2\r\n", 400),
        (b"Content-Length: 2\r\nContent-Length: 2\r\n", 400), (b"Content-Length: +2\r\n", 400),
        (b"Content-Length: 2\r\nTransfer-Encoding: chunked\r\n", 400), (b"X-Test: a\0b\r\n", 400),
        (b"Transfer-Encoding: chunked\r\n", 501), (b"X-Forwarded-For: 192.0.2.1, 192.0.2.2\r\nContent-Length: 2\r\n", 404),
    ]
    with start_gateway(binary, ["--upstream", "127.0.0.1:1", "--models", "chat"]) as (port, _):
        for extra, status in cases:
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as sock:
                sock.sendall(line + extra + b"\r\n" + (b"{}" if status == 404 else b""))
                got = parse_http(recv_all(sock))[0]
            expect(got == status, f"{extra!r}: expected {status}, got {got}")


def test_sessions_and_member_quotas(binary: Path) -> None:
    from http.client import HTTPConnection

    creds = {"email": "owner@test", "password": "owner-password"}
    member = {"email": "member@test", "password": "member-password"}
    keys = "/api/virtual-keys"
    with tempfile.TemporaryDirectory() as td, socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(8)
        up.settimeout(TIMEOUT)
        args = ["--upstream", f"127.0.0.1:{up.getsockname()[1]}", "--models", "chat", "--state", td]
        path = Path(td) / "state.json"

        def call(method, route, body=None, token="", status=200):
            headers = {"Authorization": f"Bearer {token}"} if token else None
            code, _, data = http_json(port, method, route, body, headers)
            expect(code == status, f"{method} {route} expected {status}, got {code} {data}")
            return data

        def chat(secret, reply, **extra):
            body = json.dumps({"model": "chat", "messages": [], **extra}).encode()
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                caller.settimeout(TIMEOUT)
                caller.sendall(CHAT_LINE + f"\r\nHost: local\r\nAuthorization: Bearer {secret}\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
                if up not in select.select([up, caller], [], [], TIMEOUT)[0]:
                    return parse_http(recv_all(caller))[0], None
                peer = up.accept()[0]
                with peer:
                    peer.settimeout(TIMEOUT)
                    head, sent = recv_until(peer, b"\r\n\r\n").split(b"\r\n\r\n", 1)
                    size = int(next(row.split(b":")[1] for row in head.split(b"\r\n") if row.lower().startswith(b"content-length")))
                    while len(sent) < size:
                        sent += peer.recv(16384)
                    peer.sendall(reply)
                return parse_http(recv_all(caller))[0], json.loads(sent)

        with start_gateway(binary, args) as (port, _):
            call("POST", "/api/auth/bootstrap", creds, status=201)
            admin = call("POST", "/api/auth/login", creds)["token"]
            uid = call("POST", "/api/users", dict(member, role="member"), admin, 201)["id"]
            own = call("POST", "/api/auth/login", member)["token"]
            # The state file must not hold anything that signs in.
            text = read_persisted_state_text(td)
            stored = [row["token"] for row in json.loads(text)["sessions"]]
            assert admin not in text and own not in text and len(stored) >= 2 and all(stored)
            for token in stored:
                call("GET", "/api/auth/me", token=token, status=401)
            call("GET", "/api/auth/me", status=401)

            team = call("POST", "/api/teams", {
                "name": "members", "allowed_models": ["chat"], "members_can_create_keys": True, "max_keys_per_member": 1,
                "default_key_max_requests": 5, "default_key_max_tokens": 10000, "default_key_rpm_limit": 4}, admin, 201)
            call("POST", f"/api/teams/{team['id']}/members", {"user_id": uid, "role": "member"}, admin, 201)
            spec = {"name": "mine", "team_id": team["id"]}

            def replace(old=None, status=201):
                if old:
                    call("DELETE", f"{keys}/{old}", token=own)
                return call("POST", keys, spec, own, status)

            unused = replace()
            first = replace(unused["id"])
            rows = call("GET", keys, token=own)["keys"]
            assert [row["id"] for row in rows] == [first["id"]] and rows[0]["max_requests"] == 5
            # The caller cannot opt out of usage, and a silent upstream is still counted.
            sse = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\ndata: " + b"x" * 400 + b"\n\ndata: [DONE]\n\n"
            for options in ({"include_usage": False}, None, {"include_usage": False, "x": 1}):
                code, sent = chat(first["key"], sse, stream=True, stream_options=options)
                assert code == 200 and sent["stream_options"]["include_usage"] is True, sent
            wait_for(lambda: call("GET", keys, token=own)["keys"][0]["total_tokens"] > 350)
            spent = call("GET", keys, token=own)["keys"][0]["total_tokens"]
            second = replace(first["id"])
            row = next(row for row in call("GET", keys, token=own)["keys"] if row["id"] == second["id"])
            assert (row["max_requests"], row["max_tokens"]) == (2, 10000 - spent), row
            if row["rpm_used"]:  # The window may close while the test runs.
                assert row["rpm_used"] == 3
                assert chat(second["key"], sse)[0] == 200
                code, _ = chat(second["key"], sse)
                now = next(row for row in call("GET", keys, token=own)["keys"] if row["id"] == second["id"])
                assert code == 429 or now["rpm_used"] == 1, (code, now)

            # Signing out with only the temporary session ends both.
            conn = HTTPConnection("127.0.0.1", port, timeout=TIMEOUT)
            conn.request("POST", "/api/auth/impersonate", json.dumps({"user_id": uid}), {"Authorization": f"Bearer {admin}"})
            cookies = conn.getresponse().headers.get_all("Set-Cookie")
            conn.close()
            child = next(row.split(";")[0].split("=")[1] for row in cookies if row.startswith("bf_session="))
            call("PATCH", f"{keys}/{second['id']}", {"name": "renamed"}, child)
            call("POST", "/api/auth/logout", {}, child)
            for token in (child, admin):
                call("GET", "/api/auth/me", token=token, status=401)
            admin = call("POST", "/api/auth/login", creds)["token"]
            logs = call("GET", "/api/governance/audit-logs", token=admin)["logs"]
            renamed = next(row for row in logs if row["action"] == "key.update")
            assert (renamed["actor"], renamed["impersonated_by"]) == (member["email"], creds["email"]), renamed
            assert next(row for row in logs if row["action"] == "team.create")["impersonated_by"] == ""

        # State written by an earlier release: raw tokens, no attribution field.
        state = json.loads(read_persisted_state_text(td))
        issued = {row["user_id"]: row for row in state["sessions"]}
        issued[1]["token"], issued[uid]["token"] = "legacy-admin", "legacy-member"
        state["sessions"] = list(issued.values())
        for row in state["audit_logs"]:
            row.pop("impersonated_by", None)
        write_persisted_state_text(td, json.dumps(state))
        with start_gateway(binary, args) as (port, _):
            assert call("GET", "/api/auth/me", token="legacy-admin")["id"] == 1
            assert call("GET", "/api/auth/me", token="legacy-member")["id"] == uid
            assert all(row["impersonated_by"] == "" for row in call("GET", "/api/governance/audit-logs", token="legacy-admin")["logs"])
            call("POST", "/api/auth/logout", {}, "legacy-admin")
            call("GET", "/api/auth/me", token="legacy-admin", status=401)


def test_bootstrap_token(binary: Path) -> None:
    creds = {"email": "owner@test", "password": "owner-password"}
    route = "/api/auth/bootstrap"
    with tempfile.TemporaryDirectory() as td:
        args = ["--upstream", "127.0.0.1:1", "--models", "chat", "--state", td]
        with start_gateway(binary, args, {"BLOODFROST_BOOTSTRAP_TOKEN": "setup-secret"}) as (port, _):
            for headers in (None, {"X-Bootstrap-Token": "wrong"}):
                code, _, body = http_json(port, "POST", route, creds, headers)
                expect(code == 403 and body["error"]["type"] == "bootstrap_token_required", f"unguarded setup: {code} {body}")
            expect(not http_json(port, "GET", "/api/auth/status")[2]["bootstrapped"], "rejected setup created a user")
            expect(http_json(port, "POST", route, creds, {"X-Bootstrap-Token": "setup-secret"})[0] == 201, "valid token refused")


def test_token_reservations(binary: Path) -> None:
    """A capped key must get its budget back however a request ends."""
    with tempfile.TemporaryDirectory() as td, socket.socket() as up, socket.socket() as dead:
        up.bind(LOCALHOST)
        up.listen(32)
        up.settimeout(TIMEOUT)
        dead.bind(LOCALHOST)
        addr = f"127.0.0.1:{up.getsockname()[1]}"
        models = {"chat": "local", "claude": "claude", "down": "down"}
        cfg = Path(td) / "gateway.json"
        cfg.write_text(json.dumps({
            "state_dir": td, "cache_max_entries": 10,
            "upstreams": [{"name": "local", "addr": addr}, {"name": "claude", "addr": f"http://{addr}", "provider": "anthropic"},
                          {"name": "down", "addr": f"127.0.0.1:{dead.getsockname()[1]}"}],
            "routes": [{"model": m, "targets": [{"upstream": u, "model": m}]} for m, u in models.items()],
        }))
        with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
            creds = {"email": "owner@test", "password": "owner-password"}
            http_json(port, "POST", "/api/auth/bootstrap", creds)
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            team = http_json(port, "POST", "/api/teams", {"name": "capped", "allowed_models": list(models)}, ah)[2]

            def issue(cap):
                spec = {"name": f"cap-{cap}", "team_id": team["id"], "max_tokens": cap}
                return "Bearer " + http_json(port, "POST", "/api/virtual-keys", spec, ah)[2]["key"]

            def open_request(auth, model="chat", **extra):
                body = json.dumps({"model": model, "messages": [], **extra}).encode()
                caller = socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT)
                caller.sendall(CHAT_LINE + f"\r\nHost: local\r\nAuthorization: {auth}\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
                return caller

            def accept(caller):
                if up not in select.select([up, caller], [], [], TIMEOUT)[0]:
                    raise AssertionError(f"request not admitted: {recv_all(caller)[:200]!r}")
                peer = up.accept()[0]
                peer.settimeout(TIMEOUT)
                recv_until(peer, b"\r\n\r\n")
                return peer

            tight = issue(1000)
            ok = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}"
            endings = {
                "normal": ({}, ok),
                "cache fill": ({"temperature": 0}, ok),
                "streaming": ({"stream": True}, SSE_HEAD + SSE_CHUNK_1 + SSE_CHUNK_2),
                "upstream error": ({}, b"HTTP/1.1 500 Oops\r\nContent-Length: 2\r\n\r\n{}"),
                "premature EOF": ({}, b"HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\n{}"),
                "silent EOF": ({}, b""),
                "truncated translation": ({"model": "claude"}, b"HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\n{}"),
                "malformed translation": ({"model": "claude"}, b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n{"),
            }
            for label, (extra, reply) in endings.items():
                with open_request(tight, **extra) as caller, accept(caller) as peer:
                    with open_request(tight) as rival:
                        status, _, body = parse_http(recv_all(rival))
                        expect(status == 429 and b"token_budget_exceeded" in body, f"{label}: concurrent spend allowed: {status}")
                    peer.sendall(reply)
                    peer.shutdown(socket.SHUT_WR)
                    got = recv_all(caller)
                    if label.endswith("translation"):
                        expect(parse_http(got)[0] == 502 or label.startswith("malformed"), f"{label}: {got[:200]!r}")
            with open_request(tight, temperature=0) as caller:
                expect(parse_http(recv_all(caller))[1].get("x-bloodfrost-cache") == "HIT", "expected cache hit")
            with open_request(tight, model="down") as caller:
                expect(parse_http(recv_all(caller))[0] == 502, "expected dead upstream")
            for prefix in (b"", SSE_HEAD + SSE_CHUNK_1):
                caller = open_request(tight, stream=True)
                with accept(caller) as peer:
                    if prefix:
                        peer.sendall(prefix)
                        recv_until(caller, SSE_CHUNK_1)
                    caller.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                    caller.close()
                    recv_all(peer)  # The request body may still be queued. EOF proves the close.
            with open_request(tight) as caller, accept(caller) as peer:
                peer.sendall(ok)
                expect(parse_http(recv_all(caller))[0] == 200, "budget still held after every ending")

            # A generous cap must not serialize requests that omit max_tokens.
            generous = issue(1_000_000)
            callers = [open_request(generous) for _ in range(8)]
            for caller, peer in [(c, accept(c)) for c in callers]:
                with peer:
                    peer.sendall(ok)
            for caller in callers:
                with caller:
                    expect(parse_http(recv_all(caller))[0] == 200, "generous cap refused concurrency")


def test_hot_store(binary: Path) -> None:
    with tempfile.TemporaryDirectory() as td:
        args = ["--upstream", "127.0.0.1:1", "--models", "chat", "--state", td, "--storage", "file"]
        state = Path(td) / "state.json"
        journal = Path(td) / "request_logs.jsonl"
        with start_gateway(binary, args) as (port, _):
            creds = {"email": "owner@test", "password": "owner-password"}
            http_json(port, "POST", "/api/auth/bootstrap", creds)
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            team = http_json(port, "POST", "/api/teams", {"name": "hot", "allowed_models": ["chat"]}, ah)[2]
            key = http_json(port, "POST", "/api/virtual-keys", {"name": "test", "team_id": team["id"]}, ah)[2]
            kh = {"Authorization": "Bearer " + key["key"]}

            def infer(listen):
                return http_json(listen, "POST", "/v1/chat/completions", {"model": "chat"}, kh)[0]

            def read(route):
                return http_json(port, "GET", "/api/" + route, headers=ah)[2]

            # Keep both locks unavailable for longer than a complete flush period.
            with (Path(td) / "state.lock").open() as account_lock, (Path(td) / "request_logs.lock").open() as log_lock:
                for lock in (account_lock, log_lock):
                    fcntl.flock(lock, fcntl.LOCK_EX)
                assert infer(port) == 502
                time.sleep(0.35)
                assert infer(port) == 502
                assert read("virtual-keys")["keys"][0]["requests"] == 2
                assert read("governance/usage")["usage"][0]["requests"] == 2
                assert read("governance/logs?limit=1")["total_retained"] == 2
                assert json.loads(state.read_text())["keys"][0]["requests"] == 0
            wait_for(lambda: len(journal.read_text().splitlines()) == 2)
            assert json.loads(state.read_text())["keys"][0]["requests"] == 2

            # External rename with new policy and counters must retain local deltas.
            with (Path(td) / "state.lock").open() as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                assert infer(port) == 502
                doc = json.loads(state.read_text())
                doc["keys"][0].update(requests=10, max_requests=12)
                tmp = state.with_suffix(".new")
                tmp.write_text(json.dumps(doc))
                tmp.replace(state)
                assert infer(port) == 502 and infer(port) == 429
            path = f"/api/virtual-keys/{key['id']}"
            assert http_json(port, "PATCH", path, {"max_requests": 30}, ah)[0] == 200
            assert json.loads(state.read_text())["keys"][0]["requests"] == 12
            with start_gateway(binary, args) as (second, _):
                with ThreadPoolExecutor(max_workers=12) as pool:
                    results = list(pool.map(infer, [second, port] * 20))
                assert results.count(502) == 18 and results.count(429) == 22, results
                assert read("virtual-keys")["keys"][0]["requests"] == 30
                assert read("governance/logs?limit=1")["total_retained"] == 45
        with start_gateway(binary, args) as (port, _):
            assert read("virtual-keys")["keys"][0]["requests"] == 30
            assert infer(port) == 429
            bundle = Path(td) / "import.json"
            bundle.write_text(json.dumps({"governance": {
                "teams": [{"id": "t1", "name": "new"}],
                "virtual_keys": [{"id": "vk", "name": "imported", "value": "sk-bf-test-external",
                                  "team_id": "t1", "allowed_models": ["chat"]}],
            }}))
            subprocess.run([binary, "import-bifrost", "--state", td, "--input", bundle, "--max-logs", "6000"],
                           check=True, capture_output=True, timeout=TIMEOUT)
            assert http_json(port, "POST", "/v1/chat/completions", {"model": "chat"},
                             {"x-bf-vk": "sk-bf-test-external"})[0] == 502
        assert json.loads(state.read_text())["keys"][-1]["requests"] == 1
        assert [json.loads(line)["id"] for line in journal.read_text().splitlines()] == list(range(1, 48))


def test_drain_and_recovery(binary: Path) -> None:
    with tempfile.TemporaryDirectory() as td:
        args = ["--upstream", "127.0.0.1:1", "--models", "chat", "--state", td, "--storage", "file"]
        state = Path(td) / "state.json"
        journal = Path(td) / "request_logs.jsonl"

        def stored():
            return json.loads(state.read_text())["keys"][0]["requests"], len(journal.read_text().splitlines())

        with start_gateway(binary, args) as (port, proc):
            creds = {"email": "owner@test", "password": "owner-password"}
            http_json(port, "POST", "/api/auth/bootstrap", creds)
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            team = http_json(port, "POST", "/api/teams", {"name": "hot", "allowed_models": ["chat"]}, ah)[2]
            key = http_json(port, "POST", "/api/virtual-keys", {"name": "test", "team_id": team["id"]}, ah)[2]
            kh = {"Authorization": "Bearer " + key["key"]}

            def infer(listen):
                return http_json(listen, "POST", "/v1/chat/completions", {"model": "chat"}, kh)[0]

            # Removing the journal clears history without stopping later writes.
            assert infer(port) == 502
            wait_for(lambda: stored() == (1, 1))
            journal.unlink()
            assert infer(port) == 502
            wait_for(lambda: journal.exists() and stored() == (2, 1))

            # An idle client may hold a worker for the whole grace period. Usage
            # must be durable before a supervisor escalates to SIGKILL. Leaving
            # this block sends a second SIGTERM, which must end the drain early.
            idle = socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT)
            time.sleep(0.1)
            assert infer(port) == 502
            proc.terminate()
            wait_for(lambda: stored() == (3, 2))
        idle.close()

        # A readable file that this account cannot open for writing or chmod is
        # replaced with an owner-only copy, as after a restore by another user.
        for path in (state, journal):
            path.chmod(0o444)
        with start_gateway(binary, args) as (port, _):
            assert [path.stat().st_mode & 0o777 for path in (state, journal)] == [0o600, 0o600]
            assert infer(port) == 502
        assert stored() == (4, 3)


def wait_for(predicate):
    deadline = time.monotonic() + TIMEOUT
    while not predicate():
        assert time.monotonic() < deadline, "background flush timed out"
        time.sleep(0.01)


def test_retention(binary: Path) -> None:
    with tempfile.TemporaryDirectory() as td:
        args = ["--upstream", "127.0.0.1:1", "--models", "chat,blocked", "--state", td, "--storage", "file"]
        state = Path(td) / "state.json"
        journal = Path(td) / "request_logs.jsonl"
        logs = "/api/governance/logs"
        series = "/api/governance/timeseries"
        with start_gateway(binary, args) as (port, _):
            creds = {"email": "owner@test", "password": "owner-password"}
            http_json(port, "POST", "/api/auth/bootstrap", creds)
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            team = http_json(port, "POST", "/api/teams", {"name": "old", "allowed_models": ["chat"]}, ah)[2]
            key = http_json(port, "POST", "/api/virtual-keys", {"name": "mine", "team_id": team["id"]}, ah)[2]
            kh = {"Authorization": "Bearer " + key["key"]}
        old = json.loads(state.read_text())
        for session in old["sessions"]:
            session.pop("impersonated_by_user_id", None)
            session.pop("impersonator_session_token_hash", None)
        old["teams"] = [{k: team[k] for k in ("id", "name", "allowed_models", "members")}]
        old["request_logs"] = [dict(id=old["next_id"], key_id=key["id"], team_id=team["id"], model="legacy", status=200)]
        old["next_id"] += 1
        state.write_text(json.dumps(old))
        with start_gateway(binary, args) as (port, _):
            assert http_json(port, "GET", "/api/teams", headers=ah)[2]["teams"][0]["members_can_create_keys"]
            # Neither journal nor account file locks may block inference.
            with (Path(td) / "state.lock").open() as account_lock, (Path(td) / "request_logs.lock").open() as log_lock:
                for lock in (account_lock, log_lock):
                    fcntl.flock(lock, fcntl.LOCK_EX)
                assert http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0] == 403
                time.sleep(0.35)
                assert http_json(port, "GET", logs + "?limit=1", headers=ah)[2]["total_retained"] == 2
            for _ in range(509):
                assert http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0] == 403
            wait_for(lambda: len(journal.read_text().splitlines()) >= 511)
            assert "blocked" not in state.read_text()
            page = http_json(port, "GET", logs + "?limit=1", headers=ah)[2]
            assert page["retention_limit"] == 5000 and page["total_retained"] == 511
            assert http_json(port, "GET", f"{logs}/{old['next_id'] - 1}", headers=ah)[2]["model"] == "legacy"
            assert http_json(port, "GET", series, headers=ah)[2]["retention_limit"] == 5000
            before = state.stat().st_mtime_ns

            def denied(_):
                return http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0]

            with ThreadPoolExecutor(max_workers=8) as pool:
                assert all(status == 403 for status in pool.map(denied, range(5000)))
            assert state.stat().st_mtime_ns == before
            last = http_json(port, "GET", logs + "?limit=1", headers=ah)[2]["logs"][0]["id"]
            wait_for(lambda: f'"request_id":"req_{last}"' in journal.read_text())
            ids = [json.loads(line)["id"] for line in journal.read_text().splitlines()]
            assert 5000 <= len(ids) < 5500 and ids == list(range(ids[0], ids[0] + len(ids)))
            page = http_json(port, "GET", logs + "?limit=1", headers=ah)[2]
            assert page["total_retained"] == 5000 and page["logs"][0]["id"] == ids[-1]
            assert http_json(port, "GET", f"{logs}/{old['next_id'] - 1}", headers=ah)[0] == 404
        with start_gateway(binary, args + ["--max-logs", "8"]) as (port, _):
            assert http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0] == 403
            page = http_json(port, "GET", logs + "?limit=10", headers=ah)[2]
            assert page["retention_limit"] == page["total_retained"] == len(page["logs"]) == 8
            assert len({item["id"] for item in page["logs"]}) == 8
            assert len(journal.read_text().splitlines()) <= 508
            assert http_json(port, "GET", series, headers=ah)[2]["retention_limit"] == 8


@contextlib.contextmanager
def cache_gateway(binary: Path, host: str = "127.0.0.1", *, mcp_server=False):
    with tempfile.TemporaryDirectory() as td, socket.socket() as up:
        up.bind(LOCALHOST)
        up.listen(8)
        up.settimeout(TIMEOUT)
        addr = f"{host}:{up.getsockname()[1]}"
        cfg = Path(td) / "gateway.json"
        cfg.write_text(json.dumps({
            "cache_max_entries": 5, "cache_default_enabled": True,
            "upstreams": [{"name": "local", "addr": addr}],
            "routes": [{"model": "chat", "targets": [{"upstream": "local", "model": "resolved"}]}],
            "mcp_servers": [{"name": "docs", "addr": addr}] if mcp_server else [],
        }))
        with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
            @contextlib.contextmanager
            def exchange(mcp=False):
                path = "/mcp" if mcp else "/v1/chat/completions"
                payload = ({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": {"name": "docs__search", "arguments": {}}}
                           if mcp else {"model": "chat", "temperature": 0})
                body = json.dumps(payload).encode()
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                    caller.sendall(f"POST {path} HTTP/1.1\r\nHost: local\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
                    if up not in select.select([up, caller], [], [], TIMEOUT)[0]:
                        raise AssertionError(f"{path} skipped upstream: {recv_all(caller)[:180]!r}")
                    with up.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        host_header = addr.removeprefix("http://").encode()
                        request = read_upstream_request(peer, f"POST {path} HTTP/1.1".encode(), host_header, not mcp)
                        if not mcp:
                            expect(json.loads(request)["model"] == "resolved", "model was not rewritten")
                        yield caller, peer

            yield port, exchange


def test_cache_large(binary: Path) -> None:
    suffix = b'","usage":{"total_tokens":13}}'
    prefix = b'{"content":"'
    body = prefix + b"x" * (2**21 - len(prefix) - len(suffix)) + suffix
    with cache_gateway(binary) as (port, exchange):
        for framing in ("length", "chunked", "close"):
            with exchange() as (caller, peer):
                head = b"HTTP/1.1 200 OK\r\n"
                wire = body
                if framing == "length":
                    head += f"Content-Length: {len(body)}\r\n".encode()
                elif framing == "chunked":
                    head += b"Transfer-Encoding: chunked\r\n"
                    wire = f"{len(body):x}\r\n".encode() + body + b"\r\n0\r\n\r\n"
                else:
                    head += b"Connection: close\r\n"
                # Drain concurrently even when TCP buffers are smaller than the payload.
                with ThreadPoolExecutor(max_workers=1) as pool:
                    response = pool.submit(recv_all, caller, 3 * 2**20)
                    peer.sendall(head + b"\r\n" + wire)
                    if framing == "close":
                        peer.shutdown(socket.SHUT_WR)
                    status, headers, received = parse_http(response.result())
                expect(status == 200 and headers.get("x-bloodfrost-cache") == "MISS", "expected large miss")
                expect(received == wire, f"{framing}: got {len(received)} of {len(wire)} bytes")
                if framing == "length":
                    expect(int(headers["content-length"]) == len(received), "wrong large Content-Length")
                    expect(json.loads(received)["usage"]["total_tokens"] == 13, "invalid response JSON")
                if framing == "chunked":
                    expect(headers["transfer-encoding"] == "chunked", "missing chunked header")
        expect(b"bloodfrost_tokens_total 39\n" in http_raw(port, "GET", "/metrics")[2], "lost large response usage")
        with exchange() as (caller, peer):
            peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}")
            expect(parse_http(recv_all(caller))[1]["x-bloodfrost-cache"] == "MISS", "large response cached")


def test_cache_incomplete(binary: Path, framing: bytes) -> None:
    with cache_gateway(binary) as (_, exchange):
        for _ in range(2):
            with exchange() as (caller, peer):
                peer.sendall(b"HTTP/1.1 200 OK\r\n" + framing)
                peer.shutdown(socket.SHUT_WR)
                status, _, body = parse_http(recv_all(caller))
                expect(status == 502, f"incomplete response returned {status} {body!r}")


def test_cache_boundaries(binary: Path) -> None:
    with cache_gateway(binary) as (port, exchange):
        for header in (b"Connection: close", b"Content-Length: 1000", b"Transfer-Encoding: chunked"):
            with exchange() as (caller, peer):
                partial = b"2\r\n{}\r\n" if header.startswith(b"Transfer") else b"{}"
                peer.sendall(b"HTTP/1.1 200 OK\r\n" + header + b"\r\n\r\n" + partial)
                peer.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                peer.close()
                expect(parse_http(recv_all(caller))[0] == 502, f"accepted reset during {header!r}")
        with exchange() as (caller, peer):
            peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}extra")
            status, headers, body = parse_http(recv_all(caller))
            expect(status == 200 and headers["content-length"] == "2" and body == b"{}", "read beyond declared length")
        _, headers, body = http_raw(port, "POST", "/v1/chat/completions", {"model": "chat", "temperature": 0})
        expect(headers["x-bloodfrost-cache"] == "HIT" and body == b"{}", "cached bytes outside declared body")


def test_cache_streaming(binary: Path) -> None:
    with cache_gateway(binary) as (_, exchange):
        for head in (SSE_HEAD, b"HTTP/1.1 503 Busy\r\nConnection: close\r\n\r\n"):
            with exchange() as (caller, peer):
                peer.sendall(head + SSE_CHUNK_1)
                status, headers, body = parse_http(recv_until(caller, b"\n\n"))
                expect(status == int(head.split()[1]) and headers.get("x-bloodfrost-cache") == "MISS", "bad streaming status")
                expect(body == SSE_CHUNK_1, "missing first bytes")
                peer.sendall(SSE_CHUNK_2)
                peer.shutdown(socket.SHUT_WR)
                expect(recv_all(caller) == SSE_CHUNK_2, "lost streaming tail")


def test_cache_address(binary: Path, host: str) -> None:
    with cache_gateway(binary, host) as (port, exchange):
        with exchange() as (caller, peer):
            peer.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n")
            status, headers, body = parse_http(recv_all(caller))
            expect(status == 200 and headers["x-bloodfrost-cache"] == "MISS" and body == b"{}", "bad miss")
        status, headers, body = http_raw(port, "POST", "/v1/chat/completions", {"model": "chat", "temperature": 0})
        expect(status == 200 and headers["x-bloodfrost-cache"] == "HIT" and body == b"{}", "bad hit")


def test_mcp_address(binary: Path, host: str, truncated=False) -> None:
    with cache_gateway(binary, host, mcp_server=True) as (_, exchange), exchange(mcp=True) as (caller, peer):
        body = b'{"jsonrpc":"2.0","id":1,"result":{"content":[]}}'
        length = 1000 if truncated else len(body)
        peer.sendall(f"HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n".encode() + body)
        peer.shutdown(socket.SHUT_WR)
        result = json.loads(parse_http(recv_all(caller))[2])
        if truncated:
            expect(result.get("error", {}).get("code") == -32603, f"accepted short MCP result: {result}")
        else:
            expect(result.get("result") == {"content": []}, f"bad MCP response: {result}")


def test_sqlite_persistence_and_migration(binary: Path) -> None:
    # 1) Default --state uses SQLite (0600), ignores 5,000-row cap, serves /api/system/storage + 90d/365d analytics.
    with tempfile.TemporaryDirectory() as td:
        args = ["--upstream", "127.0.0.1:1", "--models", "chat,blocked", "--state", td, "--max-logs", "5"]
        db_path = Path(td) / "bloodfrost.db"
        with start_gateway(binary, args) as (port, _):
            expect(db_path.is_file(), "default --state did not create bloodfrost.db")
            expect((db_path.stat().st_mode & 0o777) == 0o600, f"expected 0600 db perms, got {oct(db_path.stat().st_mode)}")
            creds = {"email": "admin@sqlite.test", "password": "sqlite-password-123"}
            expect(http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201, "bootstrap failed")
            admin_tok = http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
            ah = {"Authorization": f"Bearer {admin_tok}"}
            member = {"email": "member@sqlite.test", "password": "member-password-123", "role": "member"}
            expect(http_json(port, "POST", "/api/users", member, ah)[0] == 201, "create member failed")
            member_tok = http_json(port, "POST", "/api/auth/login", {"email": member["email"], "password": member["password"]})[2]["token"]
            mh = {"Authorization": f"Bearer {member_tok}"}

            # /api/system/storage requires global admin.
            expect(http_json(port, "GET", "/api/system/storage")[0] == 401, "unauth storage must 401")
            expect(http_json(port, "GET", "/api/system/storage", headers=mh)[0] == 403, "member storage must 403")
            sc, _, sinfo = http_json(port, "GET", "/api/system/storage", headers=ah)
            expect(sc == 200 and sinfo["driver"] == "sqlite" and sinfo["log_retention_days"] == 365 and sinfo["max_logs"] == 0, f"bad storage info: {sc} {sinfo}")

            team = http_json(port, "POST", "/api/teams", {"name": "sql-team", "allowed_models": ["chat"]}, ah)[2]
            key = http_json(port, "POST", "/api/virtual-keys", {"name": "sql-key", "team_id": team["id"]}, ah)[2]
            kh = {"Authorization": f"Bearer {key['key']}"}

            # Send 12 requests even though --max-logs 5 was passed: SQLite retains all 12.
            for _ in range(12):
                expect(http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0] == 403, "expected 403")

            page1 = http_json(port, "GET", "/api/governance/logs?limit=5", headers=ah)[2]
            expect(page1["retention_limit"] == 0 and page1["total_retained"] == 12 and page1["total_matched"] == 12, f"unexpected page1: {page1}")
            expect(len(page1["logs"]) == 5 and page1["has_more"] and page1["next_before_id"] is not None, f"bad cursor page1: {page1}")
            page2 = http_json(port, "GET", f"/api/governance/logs?limit=5&before_id={page1['next_before_id']}", headers=ah)[2]
            expect(len(page2["logs"]) == 5 and page2["has_more"], f"bad page2: {page2}")
            page3 = http_json(port, "GET", f"/api/governance/logs?limit=5&before_id={page2['next_before_id']}", headers=ah)[2]
            expect(len(page3["logs"]) == 2 and not page3["has_more"], f"bad page3: {page3}")

            detail = http_json(port, "GET", f"/api/governance/logs/{page1['logs'][0]['id']}", headers=ah)
            expect(detail[0] == 200 and detail[2]["id"] == page1["logs"][0]["id"], f"detail failed: {detail}")

            for win in ("90d", "365d"):
                ac, _, an = http_json(port, "GET", f"/api/governance/analytics?window={win}&group_by=team", headers=ah)
                expect(ac == 200 and an["summary"]["requests"] == 12 and an["retention_limit"] == 0, f"analytics {win} failed: {ac} {an}")

            sinfo_after = http_json(port, "GET", "/api/system/storage", headers=ah)[2]
            expect(sinfo_after["total_logs"] == 12 and sinfo_after["total_rollups"] >= 1, f"storage counts mismatch: {sinfo_after}")

        # Verify standard C sqlite3 reads bloodfrost.db cleanly after shutdown.
        with sqlite3.connect(str(db_path)) as conn:
            cnt = conn.execute("SELECT COUNT(*) FROM request_logs").fetchone()[0]
            expect(cnt == 12, f"sqlite3 saw {cnt} rows, expected 12")

        # Restart and confirm all 12 logs & rollups survive.
        with start_gateway(binary, args) as (port, _):
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            page = http_json(port, "GET", "/api/governance/logs?limit=2", headers=ah)[2]
            expect(page["total_retained"] == 12, f"post-restart retained mismatch: {page}")

    # 2) Automatic zero-data-loss migration from legacy --storage file directory -> default sqlite.
    with tempfile.TemporaryDirectory() as td:
        file_args = ["--upstream", "127.0.0.1:1", "--models", "chat,blocked", "--state", td, "--storage", "file"]
        creds = {"email": "mig@sqlite.test", "password": "migrate-password-123"}
        with start_gateway(binary, file_args) as (port, _):
            expect(http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201, "legacy bootstrap failed")
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            team = http_json(port, "POST", "/api/teams", {"name": "legacy-team", "allowed_models": ["chat"]}, ah)[2]
            key = http_json(port, "POST", "/api/virtual-keys", {"name": "legacy-key", "team_id": team["id"]}, ah)[2]
            kh = {"Authorization": f"Bearer {key['key']}"}
            for _ in range(4):
                expect(http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0] == 403, "expected 403")
        expect((Path(td) / "state.json").is_file() and (Path(td) / "request_logs.jsonl").is_file(), "legacy files missing")

        # Start with default (sqlite) against the same directory.
        sql_args = ["--upstream", "127.0.0.1:1", "--models", "chat,blocked", "--state", td]
        with start_gateway(binary, sql_args) as (port, _):
            ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
            sinfo = http_json(port, "GET", "/api/system/storage", headers=ah)[2]
            expect(sinfo["driver"] == "sqlite" and sinfo["migrated_from_file"] is True and sinfo["total_logs"] == 4, f"migration info mismatch: {sinfo}")
            expect((Path(td) / "state.json.pre-sqlite.bak").is_file(), "missing state.json backup")
            expect((Path(td) / "request_logs.jsonl.pre-sqlite.bak").is_file(), "missing request_logs backup")
            # Send 2 more requests post-migration and confirm monotonic IDs + analytics totals = 6.
            kh = {"Authorization": f"Bearer {key['key']}"}
            for _ in range(2):
                expect(http_json(port, "POST", "/v1/chat/completions", {"model": "blocked"}, kh)[0] == 403, "expected 403")
            an = http_json(port, "GET", "/api/governance/analytics?window=24h", headers=ah)[2]
            expect(an["summary"]["requests"] == 6, f"post-migration analytics mismatch: {an}")

        # 3) Rolling back to --storage file after migration must fail cleanly (no open bootstrap).
        rollback = subprocess.run(
            [str(binary), "--upstream", "127.0.0.1:1", "--models", "chat", "--state", td, "--storage", "file"],
            capture_output=True, text=True, timeout=5,
        )
        expect(rollback.returncode != 0 and "bloodfrost.db" in rollback.stderr, f"expected rollback refusal, got rc={rollback.returncode} stderr={rollback.stderr!r}")

    # 4) import-bifrost --dry-run must never create bloodfrost.db on disk.
    with tempfile.TemporaryDirectory() as td:
        inp = Path(td) / "bifrost.json"
        inp.write_text(json.dumps({"teams": [{"name": "dry", "allowed_models": ["chat"]}]}), encoding="utf-8")
        out_dir = Path(td) / "state"
        out_dir.mkdir()
        dry = subprocess.run(
            [str(binary), "import-bifrost", "--input", str(inp), "--state", str(out_dir), "--dry-run"],
            capture_output=True, text=True, timeout=10,
        )
        expect(dry.returncode == 0, f"dry-run failed: {dry.stderr}")
        expect(not (out_dir / "bloodfrost.db").exists(), "dry-run must not create bloodfrost.db")


def test_sqlite_concurrency_and_shared_budgets(binary: Path) -> None:
    # 1) Concurrent inference + key creation/revocation stress: 0 crashes, exact usage, immediate revocation & acceptance.
    def upstream_reply(body: bytes) -> bytes:
        req = json.loads(body)
        if req.get("model") == "huge":
            payload = {
                "id": "cmpl-huge",
                "object": "chat.completion",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 9223372036854775807, "completion_tokens": 10, "total_tokens": 9223372036854775807},
            }
        else:
            payload = {
                "id": "cmpl-ok",
                "object": "chat.completion",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 4, "total_tokens": 7},
            }
        raw = json.dumps(payload).encode()
        return f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {len(raw)}\r\nConnection: close\r\n\r\n".encode() + raw

    def serve_mock(sock: socket.socket, stop: threading.Event) -> None:
        sock.settimeout(0.1)
        while not stop.is_set():
            try:
                conn, _ = sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                data = b""
                while b"\r\n\r\n" not in data:
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    data += chunk
                head, _, rest = data.partition(b"\r\n\r\n")
                cl = 0
                for line in head.decode("utf-8", "replace").split("\r\n")[1:]:
                    if line.lower().startswith("content-length:"):
                        cl = int(line.split(":", 1)[1].strip())
                while len(rest) < cl:
                    chunk = conn.recv(4096)
                    if not chunk:
                        break
                    rest += chunk
                conn.sendall(upstream_reply(rest[:cl]))
            except OSError:
                pass
            finally:
                conn.close()

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as srv:
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 0))
        srv.listen(64)
        up_port = srv.getsockname()[1]
        stop_up = threading.Event()
        up_thread = threading.Thread(target=serve_mock, args=(srv, stop_up), daemon=True)
        up_thread.start()
        try:
            with tempfile.TemporaryDirectory() as td:
                args = ["--upstream", f"127.0.0.1:{up_port}", "--models", "chat,huge", "--state", td]
                with start_gateway(binary, args) as (port, proc):
                    creds = {"email": "stress@sqlite.test", "password": "stress-password-123"}
                    expect(http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201, "bootstrap failed")
                    ah = {"Authorization": "Bearer " + http_json(port, "POST", "/api/auth/login", creds)[2]["token"]}
                    team = http_json(port, "POST", "/api/teams", {"name": "stress-team", "allowed_models": ["chat", "huge"]}, ah)[2]
                    steady = http_json(port, "POST", "/api/virtual-keys", {"name": "steady-key", "team_id": team["id"]}, ah)[2]
                    sh = {"Authorization": f"Bearer {steady['key']}"}

                    errors: list[str] = []
                    served = [0]
                    lock = threading.Lock()
                    deadline = time.monotonic() + 2.5

                    def inf_worker() -> None:
                        local = 0
                        while time.monotonic() < deadline:
                            try:
                                code, _, _ = http_json(port, "POST", "/v1/chat/completions", {"model": "chat", "messages": [{"role": "user", "content": "hi"}]}, sh)
                                if code == 200:
                                    local += 1
                                else:
                                    with lock:
                                        errors.append(f"unexpected inf status {code}")
                            except Exception as exc:
                                with lock:
                                    errors.append(f"inf exc: {exc}")
                                break
                        with lock:
                            served[0] += local

                    def key_churn_worker(idx: int) -> None:
                        n = 0
                        while time.monotonic() < deadline:
                            n += 1
                            try:
                                c1, _, created = http_json(port, "POST", "/api/virtual-keys", {"name": f"churn-{idx}-{n}", "team_id": team["id"]}, ah)
                                if c1 != 201:
                                    with lock:
                                        errors.append(f"create key status {c1}")
                                    continue
                                kh = {"Authorization": f"Bearer {created['key']}"}
                                c_ok, _, _ = http_json(port, "POST", "/v1/chat/completions", {"model": "chat", "messages": [{"role": "user", "content": "hi"}]}, kh)
                                if c_ok != 200:
                                    with lock:
                                        errors.append(f"brand new key rejected: {c_ok}")
                                c_del, _, _ = http_json(port, "DELETE", f"/api/virtual-keys/{created['id']}", headers=ah)
                                if c_del != 200:
                                    with lock:
                                        errors.append(f"revoke status {c_del}")
                                    continue
                                c_rev, _, _ = http_json(port, "POST", "/v1/chat/completions", {"model": "chat", "messages": [{"role": "user", "content": "hi"}]}, kh)
                                if c_rev != 401:
                                    with lock:
                                        errors.append(f"revoked key accepted immediately: {c_rev}")
                            except Exception as exc:
                                with lock:
                                    errors.append(f"churn exc: {exc}")
                                break

                    workers = [threading.Thread(target=inf_worker) for _ in range(4)] + [
                        threading.Thread(target=key_churn_worker, args=(i,)) for i in range(2)
                    ]
                    for w in workers:
                        w.start()
                    for w in workers:
                        w.join()
                    expect(proc.poll() is None, f"gateway crashed during concurrency stress (rc={proc.returncode})")
                    expect(not errors, f"concurrency stress errors: {errors[:5]}")
                    expect(served[0] >= 20, f"too few stress requests served: {served[0]}")

                    # Send an oversized-token response and confirm logs + analytics stay healthy.
                    c_huge, _, _ = http_json(port, "POST", "/v1/chat/completions", {"model": "huge", "messages": [{"role": "user", "content": "hi"}]}, sh)
                    expect(c_huge == 200, f"huge token response failed: {c_huge}")
                    served[0] += 1

                    # Flush & verify exact key.requests == served[0] (no double counting).
                    time.sleep(0.4)
                    keys_body = http_json(port, "GET", "/api/virtual-keys", headers=ah)[2]["keys"]
                    steady_rec = [k for k in keys_body if k["id"] == steady["id"]][0]
                    expect(steady_rec["requests"] == served[0], f"usage drift: key.requests={steady_rec['requests']} vs served={served[0]}")
                    an_code, _, an_body = http_json(port, "GET", "/api/governance/analytics?window=24h", headers=ah)
                    expect(an_code == 200 and an_body["summary"]["requests"] >= served[0], f"analytics unhealthy after huge tokens: {an_code} {an_body}")

            # 2) Shared SQLite directory enforces strict max_requests=10 across two gateways.
            with tempfile.TemporaryDirectory() as td:
                args = ["--upstream", f"127.0.0.1:{up_port}", "--models", "chat", "--state", td]
                with start_gateway(binary, args) as (p1, _):
                    creds = {"email": "shared@sqlite.test", "password": "shared-password-123"}
                    expect(http_json(p1, "POST", "/api/auth/bootstrap", creds)[0] == 201, "bootstrap failed")
                    ah = {"Authorization": "Bearer " + http_json(p1, "POST", "/api/auth/login", creds)[2]["token"]}
                    team = http_json(p1, "POST", "/api/teams", {"name": "shared-team", "allowed_models": ["chat"]}, ah)[2]
                    capped = http_json(p1, "POST", "/api/virtual-keys", {"name": "capped-10", "team_id": team["id"], "max_requests": 10}, ah)[2]
                    kh = {"Authorization": f"Bearer {capped['key']}"}
                    with start_gateway(binary, args) as (p2, _):
                        results: list[int] = []
                        rlock = threading.Lock()
                        def fire(target_port: int) -> None:
                            for _ in range(10):
                                code, _, _ = http_json(target_port, "POST", "/v1/chat/completions", {"model": "chat", "messages": [{"role": "user", "content": "hi"}]}, kh)
                                with rlock:
                                    results.append(code)
                        t1 = threading.Thread(target=fire, args=(p1,))
                        t2 = threading.Thread(target=fire, args=(p2,))
                        t1.start(); t2.start(); t1.join(); t2.join()
                        ok_count = sum(1 for c in results if c == 200)
                        rl_count = sum(1 for c in results if c == 429)
                        expect(ok_count == 10 and rl_count == 10, f"shared sqlite budget overshoot: ok={ok_count} 429={rl_count} results={results}")
        finally:
            stop_up.set()
            up_thread.join(timeout=2)


TESTS = (
    ("cache_large", test_cache_large),
    ("cache_short", lambda b: test_cache_incomplete(b, b'Content-Length: 1000\r\n\r\n{"ok":true}')),
    ("cache_short_chunked", lambda b: test_cache_incomplete(b, b"Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n")),
    ("cache_missing_zero", lambda b: test_cache_incomplete(b, b"Transfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n")),
    ("cache_boundaries", test_cache_boundaries),
    ("cache_streaming", test_cache_streaming),
    ("cache_http", lambda b: test_cache_address(b, "http://127.0.0.1")),
    ("cache_dns", lambda b: test_cache_address(b, "localhost")),
    ("mcp_http", lambda b: test_mcp_address(b, "http://127.0.0.1")),
    ("mcp_dns", lambda b: test_mcp_address(b, "localhost")),
    ("mcp_short", lambda b: test_mcp_address(b, "127.0.0.1", truncated=True)),
    ("hardening", test_hardening),
    ("request_framing", test_request_framing),
    ("sessions_and_member_quotas", test_sessions_and_member_quotas),
    ("bootstrap_token", test_bootstrap_token),
    ("token_reservations", test_token_reservations),
    ("hot_store", test_hot_store),
    ("drain_and_recovery", test_drain_and_recovery),
    ("retention", test_retention),
    ("sqlite_persistence_and_migration", test_sqlite_persistence_and_migration),
    ("sqlite_concurrency_and_shared_budgets", test_sqlite_concurrency_and_shared_budgets),
    ("model_alias_analytics", test_model_alias_analytics),
    ("explicit_route_aliases", test_explicit_route_aliases),
    ("console_v2", test_console_v2),
    ("health_models_and_routing", test_health_models_and_routing),
    ("streaming_framing_and_rst", test_streaming_framing_and_rst),
    ("auth_rbac_keys_budgets_rewrite_and_admin", test_auth_rbac_keys_budgets_rewrite_and_admin),
    ("multi_upstream_failover", test_multi_upstream_failover),
    ("invitations_and_signup_flow", test_invitations_and_signup_flow),
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, help="Path to compiled bloodfrost executable")
    args = parser.parse_args()

    binary = Path(args.binary).expanduser().resolve()
    if not binary.is_file() or not os.access(binary, os.X_OK):
        print(f"ERROR: binary not found or not executable: {binary}", file=sys.stderr)
        return 2

    start_all = time.monotonic()
    failed: list[str] = []
    for name, fn in TESTS:
        t0 = time.monotonic()
        try:
            fn(binary)
            print(f"[PASS] {name} ({time.monotonic() - t0:.2f}s)", flush=True)
        except Exception as exc:
            failed.append(name)
            print(f"[FAIL] {name} ({time.monotonic() - t0:.2f}s): {exc}", file=sys.stderr, flush=True)

    elapsed = time.monotonic() - start_all
    print(f"Integration summary: {len(TESTS) - len(failed)}/{len(TESTS)} passed in {elapsed:.2f}s", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
