"""Black-box acceptance suite for Blood Gateway across progressive milestones.

Linux candidates run only inside an isolated loopback namespace (Bubblewrap).
"""

import contextlib
import json
import os
import select
import socket
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ADDR = ("127.0.0.1", 0)
TIMEOUT = 3
CHAT = b"POST /v1/chat/completions HTTP/1.1"
EMBED = b"POST /v1/embeddings HTTP/1.1"
ALIAS = "ryzen/fx"
STREAM_HEAD = (
    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
)
FIRST = b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'
LAST = b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'


def expect(test, reason):
    if not test:
        raise ValueError(reason)


def until(sock, marker):
    data = b""
    while marker not in data:
        chunk = sock.recv(8192)
        expect(chunk, "premature EOF")
        data += chunk
        expect(len(data) <= 131072, "reply too large")
    return data


def complete(sock):
    data = b""
    while True:
        chunk = sock.recv(8192)
        if not chunk:
            return data
        data += chunk
        expect(len(data) <= 262144, "reply too large")


def parse_http(raw):
    expect(b"\r\n\r\n" in raw, f"malformed HTTP response: {raw[:96]!r}")
    head, body = raw.split(b"\r\n\r\n", 1)
    lines = head.split(b"\r\n")
    parts = lines[0].split(b" ", 2)
    expect(len(parts) >= 2 and parts[0] == b"HTTP/1.1", f"bad status line: {lines[0]!r}")
    code = int(parts[1])
    headers = {}
    for line in lines[1:]:
        if b":" in line:
            k, v = line.split(b":", 1)
            headers[k.strip().lower().decode("latin-1")] = v.strip().decode("latin-1")
    return code, headers, body


def http_req(port, method, path, body=None, headers=None):
    payload = b""
    if body is not None:
        payload = (
            json.dumps(body, ensure_ascii=False).encode("utf-8")
            if isinstance(body, (dict, list))
            else (body.encode("utf-8") if isinstance(body, str) else body)
        )
    hdrs = {"Host": f"127.0.0.1:{port}", "Connection": "close"}
    if payload:
        hdrs["Content-Type"] = "application/json"
        hdrs["Content-Length"] = str(len(payload))
    elif method in ("POST", "PUT", "PATCH"):
        hdrs["Content-Length"] = "0"
    if headers:
        hdrs.update(headers)
    req = (
        f"{method} {path} HTTP/1.1\r\n".encode("ascii")
        + "".join(f"{k}: {v}\r\n" for k, v in hdrs.items()).encode("latin-1")
        + b"\r\n"
        + payload
    )
    with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as sock:
        sock.settimeout(TIMEOUT)
        sock.sendall(req)
        raw = complete(sock)
    return parse_http(raw)


def http_json(port, method, path, body=None, headers=None):
    code, hdrs, raw_body = http_req(port, method, path, body=body, headers=headers)
    parsed = None
    if raw_body.strip():
        try:
            parsed = json.loads(raw_body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            parsed = raw_body.decode("utf-8", errors="replace")
    return code, hdrs, parsed


@contextlib.contextmanager
def exchange(request=CHAT, model=ALIAS, streaming=False, offline=False, alias=ALIAS):
    with socket.socket() as upstream:
        upstream.bind(ADDR)
        if not offline:
            upstream.listen(1)
        up_port = upstream.getsockname()[1]
        if offline:
            upstream.close()
        proc = subprocess.Popen(
            ["./proxy", str(up_port), alias],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
        )
        try:
            expect(select.select([proc.stdout], [], [], TIMEOUT)[0], "no port advertised")
            port = int(proc.stdout.readline(16))
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                body = json.dumps(
                    {
                        "stream": streaming,
                        "messages": [{"role": "user", "content": "λ / 👋"}],
                        "model": model,
                    },
                    ensure_ascii=False,
                    indent=1,
                ).encode()
                caller.sendall(
                    request
                    + b"\r\nHost: test\r\nAuthorization: Bearer local-only\r\n"
                    b"X-Internal: private\r\nContent-Length: "
                    + str(len(body)).encode()
                    + b"\r\n\r\n"
                    + body
                )
                yield caller, upstream, body
        finally:
            proc.stdout.close()
            if proc.poll() is None:
                proc.kill()
            proc.wait()


def local_status(caller, code):
    response = complete(caller)
    expect(
        response.startswith(b"HTTP/1.1 " + code + b" ") and b"\r\n\r\n" in response,
        f"expected HTTP {code.decode()}, got {response[:72]!r}",
    )


def route():
    for line, model in [
        (b"POST /v1/chat/completions/extra HTTP/1.1", ALIAS),
        (b"POST /v1/chat/completions HTTP/1.0", ALIAS),
        (CHAT + b" ", ALIAS),
        (b"GET /v1/chat/completions HTTP/1.1", ALIAS),
        (CHAT, ALIAS + "-unknown"),
    ]:
        with exchange(line, model) as (caller, upstream, _):
            local_status(caller, b"404")
            expect(
                not select.select([upstream], [], [], 0)[0],
                "rejected request reached upstream",
            )


def receive_request(conn, upstream, body, expected_line=CHAT):
    head, payload = until(conn, b"\r\n\r\n").split(b"\r\n\r\n", 1)
    lines = head.split(b"\r\n")
    expect(lines[0] == expected_line, f"wrong upstream line: {lines[0]!r}")
    headers = {}
    for line in lines[1:]:
        key, value = line.split(b":", 1)
        key = key.strip().lower()
        expect(key not in headers, "duplicate header")
        headers[key] = value.strip()
    expected = {
        b"host": b"127.0.0.1:" + str(upstream.getsockname()[1]).encode(),
        b"content-length": str(len(body)).encode(),
        b"content-type": b"application/json",
        b"connection": b"close",
    }
    expect(
        headers == expected,
        "send only Host with port, Content-Length, Content-Type and Connection",
    )
    while len(payload) < len(body):
        extra = conn.recv(8192)
        expect(extra, "incomplete body")
        payload += extra
    expect(payload == body, "JSON bytes changed")


def proxy(mode):
    streaming = mode in ("stream", "disconnect")
    alias = "model-B" if mode == "forward" else ALIAS
    with exchange(model=alias, streaming=streaming, alias=alias) as (
        caller,
        upstream,
        body,
    ):
        ready = select.select([caller, upstream], [], [], TIMEOUT)[0]
        expect(upstream in ready, "valid request did not reach the configured upstream")
        with upstream.accept()[0] as conn:
            conn.settimeout(TIMEOUT)
            receive_request(conn, upstream, body)
            if not streaming:
                status = b"429 Too Many Requests" if mode == "errors" else b"200 OK"
                payload = (
                    b'{"error":"retry later"}'
                    if mode == "errors"
                    else b'{"choices":[{"text":"ok"}]}'
                )
                reply = (
                    b"HTTP/1.1 "
                    + status
                    + b"\r\nContent-Type: application/json\r\nContent-Length: "
                    + str(len(payload)).encode()
                    + b"\r\nConnection: close\r\n\r\n"
                    + payload
                )
                conn.sendall(reply)
                conn.shutdown(socket.SHUT_WR)
                expect(
                    complete(caller) == reply,
                    "upstream response bytes or status changed",
                )
                return

            conn.sendall(STREAM_HEAD + FIRST)
            expect(until(caller, FIRST) == STREAM_HEAD + FIRST, "altered first SSE record")
            if mode == "stream":
                conn.sendall(LAST)
                conn.shutdown(socket.SHUT_WR)
                expect(complete(caller) == LAST, "altered or missing SSE terminator")
            else:
                caller.setsockopt(
                    socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0)
                )
                caller.close()
                for _ in range(20):
                    try:
                        conn.sendall(FIRST)
                        if select.select([conn], [], [], 0.05)[0] and conn.recv(1) == b"":
                            return
                    except (BrokenPipeError, ConnectionResetError):
                        return
                raise ValueError("upstream still open after downstream reset")


@contextlib.contextmanager
def running(alias=ALIAS, extra_args=()):
    with socket.socket() as upstream:
        upstream.bind(ADDR)
        upstream.listen(32)
        upstream.settimeout(TIMEOUT)
        cmd = ["./proxy", str(upstream.getsockname()[1]), alias, *extra_args]
        with subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE
        ) as proc:
            try:
                expect(
                    select.select([proc.stdout], [], [], TIMEOUT)[0],
                    "no port advertised",
                )
                port = int(proc.stdout.readline(16))
                yield upstream, port, proc
                expect(proc.poll() is None, "listener died after serving clients")
            finally:
                proc.stdout.close()
                if proc.poll() is None:
                    proc.kill()
                proc.wait()


def send(caller, tag, stream=False, model=ALIAS, line=CHAT, auth=None):
    body = json.dumps(dict(model=model, stream=stream, user=tag)).encode()
    extra = f"Authorization: Bearer {auth}\r\n".encode() if auth else b""
    caller.sendall(
        line
        + b"\r\nHost: local\r\n"
        + extra
        + b"Content-Length: "
        + str(len(body)).encode()
        + b"\r\n\r\n"
        + body
    )
    return body


def answer(upstream, caller, tag, model=ALIAS, line=CHAT, auth=None):
    body = send(caller, tag, model=model, line=line, auth=auth)
    expect(
        select.select([upstream], [], [], TIMEOUT)[0],
        f"{tag} never reached upstream on the same server",
    )
    with upstream.accept()[0] as peer:
        peer.settimeout(TIMEOUT)
        receive_request(peer, upstream, body, expected_line=line)
        reply = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n" + tag.encode()
        peer.sendall(reply)
        peer.shutdown(socket.SHUT_WR)
        expect(complete(caller) == reply, f"wrong reply for {tag}")


def lifecycle(mode):
    with running() as (upstream, port, _):

        def connect():
            return socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT)

        if mode == "repeat":
            for i in range(20):
                with connect() as client:
                    answer(upstream, client, f"round-{i}")
        elif mode == "recovery":
            with connect() as broken:
                broken.sendall(CHAT + b"\r\nContent-Length: 60\r\n\r\n{")
            with connect() as rejected:
                rejected.sendall(b"GET /wrong HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}")
                local_status(rejected, b"404")
            with connect() as client:
                answer(upstream, client, "after-bad-requests")
        elif mode == "parallel":
            with connect() as slow, connect() as stream:
                slow.sendall(CHAT + b"\r\nHost: partial")
                body = send(stream, "first", True)
                expect(
                    select.select([upstream], [], [], TIMEOUT)[0],
                    "incomplete headers blocked the SSE client",
                )
                with upstream.accept()[0] as peer:
                    peer.settimeout(TIMEOUT)
                    receive_request(peer, upstream, body)
                    peer.sendall(STREAM_HEAD + FIRST)
                    expect(
                        until(stream, FIRST) == STREAM_HEAD + FIRST,
                        "missing first event",
                    )
                    for tag in ["during-stream", "still-streaming"]:
                        with connect() as client:
                            answer(upstream, client, tag)
                    peer.sendall(LAST)
                    peer.shutdown(socket.SHUT_WR)
                    expect(complete(stream) == LAST, "mixed or lost response bytes")
            with connect() as client:
                answer(upstream, client, "after-stream")
        elif mode == "slow_clients":
            # M1b regression #1: 1 active SSE + 4 partial-header clients must NOT
            # exhaust the server or block a 6th valid chat client.
            slow_socks = []
            try:
                with connect() as stream:
                    body = send(stream, "sse-holder", True)
                    expect(
                        select.select([upstream], [], [], TIMEOUT)[0],
                        "SSE failed to reach upstream",
                    )
                    with upstream.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        receive_request(peer, upstream, body)
                        peer.sendall(STREAM_HEAD + FIRST)
                        expect(
                            until(stream, FIRST) == STREAM_HEAD + FIRST,
                            "missing initial SSE chunk",
                        )
                        for _ in range(4):
                            s = connect()
                            s.sendall(CHAT + b"\r\nHost: slow-partial")
                            slow_socks.append(s)
                        # A 6th valid client MUST complete promptly!
                        with connect() as fast:
                            fast.settimeout(1.5)
                            answer(upstream, fast, "beyond-4-slow")
                        peer.sendall(LAST)
                        peer.shutdown(socket.SHUT_WR)
                        expect(complete(stream) == LAST, "SSE tail corrupted")
            finally:
                for s in slow_socks:
                    s.close()
            with connect() as after:
                answer(upstream, after, "after-slow-release")


def framed(mode):
    with exchange(streaming=mode == "chunked") as (caller, upstream, body):
        upstream.settimeout(TIMEOUT)
        with upstream.accept()[0] as peer:
            peer.settimeout(TIMEOUT)
            receive_request(peer, upstream, body)
            if mode == "exact_length":
                # M1b regression #2: single write containing trailing bytes beyond Content-Length
                head = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\n"
                peer.sendall(head + b"okEXTRA")
                got = complete(caller)
                expect(
                    got == head + b"ok",
                    f"forwarded bytes past Content-Length: got {got!r}",
                )
                expect(
                    select.select([peer], [], [], 1.5)[0] and peer.recv(1) == b"",
                    "upstream socket not closed after exact Content-Length",
                )
                return
            if mode == "idle_rst":
                # M1b regression #3: upstream sends headers then stays idle; client RSTs.
                head = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5\r\n\r\n"
                peer.sendall(head)
                expect(until(caller, b"\r\n\r\n") == head, "headers not forwarded")
                caller.setsockopt(
                    socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0)
                )
                caller.close()
                # Upstream sends NOTHING more. Proxy must still detect client RST and close peer!
                ready = select.select([peer], [], [], 1.5)[0]
                expect(
                    bool(ready) and peer.recv(1) == b"",
                    "idle upstream was not closed within 1.5s after downstream RST",
                )
                return

            if mode == "length":
                payload = "λ 👋\r\n0\r\n\r\n".encode() + b"x" * 10309
                head = (
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\ncOnTeNt-LeNgTh: "
                    + str(len(payload)).encode()
                    + b"\r\n\r\n"
                )
                first, last = head + payload[:14], payload[14:]
            else:

                def chunk(data):
                    return b"%X\r\n" % len(data) + data + b"\r\n"

                head = (
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n"
                    b"Transfer-Encoding: chunked\r\n\r\n"
                )
                first = head + chunk(FIRST + b": note\r\n0\r\n\r\n\n")
                last = chunk(LAST) + b"0\r\n\r\n"
            peer.sendall(first[:13])
            expect(until(caller, first[:13]) == first[:13], "buffered initial bytes")
            peer.sendall(first[13:])
            expect(
                until(caller, first[13:]) == first[13:],
                "buffered or changed first fragment",
            )
            expect(
                not select.select([caller], [], [], 0.08)[0],
                "closed before the final bytes",
            )
            peer.sendall(last[:-1])
            expect(
                until(caller, last[:-1]) == last[:-1], "lost data before final byte"
            )
            expect(
                not select.select([caller], [], [], 0.08)[0], "closed one byte early"
            )
            peer.sendall(last[-1:])
            expect(select.select([caller], [], [], TIMEOUT)[0], "final byte missing")
            expect(caller.recv(1) == last[-1:], "wrong final byte")
            expect(
                select.select([caller], [], [], TIMEOUT)[0] and caller.recv(1) == b"",
                f"{mode} response complete but downstream still waits for upstream EOF",
            )
            expect(peer.recv(1) == b"", "upstream socket was not released")


# --- Milestone 2: OpenAI-compatible API, Health, Multi-model, Embeddings ---


def m2_checks(mode):
    aliases = "alpha/model,beta/model,embed-1"
    with running(alias=aliases) as (upstream, port, _):
        if mode == "health":
            code, hdrs, data = http_json(port, "GET", "/health")
            expect(code == 200, f"GET /health expected 200, got {code}")
            expect(
                isinstance(data, dict) and data.get("status") == "ok",
                f"GET /health expected {{\"status\":\"ok\"}}, got {data!r}",
            )
            expect(
                not select.select([upstream], [], [], 0.05)[0],
                "/health must not contact upstream",
            )
        elif mode == "models":
            code, hdrs, data = http_json(port, "GET", "/v1/models")
            expect(code == 200, f"GET /v1/models expected 200, got {code}")
            expect(
                isinstance(data, dict) and data.get("object") == "list",
                f"bad /v1/models envelope: {data!r}",
            )
            ids = [item.get("id") for item in data.get("data", []) if isinstance(item, dict)]
            expect(
                ids == ["alpha/model", "beta/model", "embed-1"],
                f"expected model list ['alpha/model','beta/model','embed-1'], got {ids!r}",
            )
            expect(
                all(item.get("object") == "model" for item in data["data"]),
                "each model item must have object=='model'",
            )
            expect(
                not select.select([upstream], [], [], 0.05)[0],
                "/v1/models must not contact upstream",
            )
        elif mode == "multi_model":
            for m in ("alpha/model", "beta/model"):
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                    answer(upstream, c, f"ok-{m}", model=m)
            code, _, _ = http_json(
                port,
                "POST",
                "/v1/chat/completions",
                body={"model": "gamma/unknown", "messages": []},
            )
            expect(code == 404, f"unknown model expected 404, got {code}")
        elif mode == "embeddings":
            with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                answer(upstream, c, "embed-ok", model="embed-1", line=EMBED)
            code, _, _ = http_json(
                port,
                "POST",
                "/v1/embeddings",
                body={"model": "nope", "input": "hello"},
            )
            expect(code == 404, f"unknown embedding model expected 404, got {code}")


# --- Milestone 3: Accounts, Sessions, Teams, RBAC, Virtual Keys & Audit Logs ---


def bootstrap_and_login(port):
    code, _, boot = http_json(
        port,
        "POST",
        "/api/auth/bootstrap",
        body={"email": "admin@local", "password": "correct-horse-battery"},
    )
    expect(code in (200, 201), f"bootstrap failed: {code} {boot!r}")
    code, _, login = http_json(
        port,
        "POST",
        "/api/auth/login",
        body={"email": "admin@local", "password": "correct-horse-battery"},
    )
    expect(code == 200 and isinstance(login, dict) and login.get("token"), f"admin login failed: {code} {login!r}")
    return login["token"]


def m3_checks(mode):
    aliases = "model-a,model-b"
    with tempfile.TemporaryDirectory(prefix="gw-state-") as state_dir:
        with running(alias=aliases, extra_args=("--state", state_dir)) as (
            upstream,
            port,
            _,
        ):
            if mode == "accounts_auth":
                token = bootstrap_and_login(port)
                # Second bootstrap must fail (409)
                c2, _, _ = http_json(
                    port,
                    "POST",
                    "/api/auth/bootstrap",
                    body={"email": "evil@local", "password": "pw"},
                )
                expect(c2 == 409, f"duplicate bootstrap must return 409, got {c2}")
                # Wrong password must fail (401)
                c3, _, _ = http_json(
                    port,
                    "POST",
                    "/api/auth/login",
                    body={"email": "admin@local", "password": "wrong"},
                )
                expect(c3 == 401, f"bad password expected 401, got {c3}")
                # Verify password is NOT stored in plaintext anywhere in state_dir
                for p in Path(state_dir).rglob("*"):
                    if p.is_file():
                        expect(
                            b"correct-horse-battery" not in p.read_bytes(),
                            f"plaintext password stored in {p.name}",
                        )
                # /api/auth/me works with bearer session
                c4, _, me = http_json(
                    port,
                    "GET",
                    "/api/auth/me",
                    headers={"Authorization": f"Bearer {token}"},
                )
                expect(
                    c4 == 200 and isinstance(me, dict) and me.get("email") == "admin@local" and me.get("role") == "admin",
                    f"bad /api/auth/me: {c4} {me!r}",
                )
                # Logout invalidates session
                c5, _, _ = http_json(
                    port,
                    "POST",
                    "/api/auth/logout",
                    headers={"Authorization": f"Bearer {token}"},
                )
                expect(c5 in (200, 204), f"logout failed: {c5}")
                c6, _, _ = http_json(
                    port,
                    "GET",
                    "/api/auth/me",
                    headers={"Authorization": f"Bearer {token}"},
                )
                expect(c6 == 401, f"session still valid after logout: {c6}")
                return

            admin_tok = bootstrap_and_login(port)
            ah = {"Authorization": f"Bearer {admin_tok}"}

            # Create two users (Alice and Bob) and two teams (Team A -> model-a, Team B -> model-b)
            cu1, _, u_alice = http_json(
                port,
                "POST",
                "/api/users",
                body={"email": "alice@local", "password": "alice-secret-pw", "role": "member"},
                headers=ah,
            )
            expect(cu1 in (200, 201) and isinstance(u_alice, dict) and u_alice.get("id"), f"create alice: {cu1} {u_alice!r}")
            cu2, _, u_bob = http_json(
                port,
                "POST",
                "/api/users",
                body={"email": "bob@local", "password": "bob-secret-pw", "role": "member"},
                headers=ah,
            )
            expect(cu2 in (200, 201) and isinstance(u_bob, dict) and u_bob.get("id"), f"create bob: {cu2} {u_bob!r}")

            ct1, _, team_a = http_json(
                port,
                "POST",
                "/api/teams",
                body={"name": "team-a", "allowed_models": ["model-a"]},
                headers=ah,
            )
            expect(ct1 in (200, 201) and isinstance(team_a, dict) and team_a.get("id"), f"create team-a: {ct1} {team_a!r}")
            ct2, _, team_b = http_json(
                port,
                "POST",
                "/api/teams",
                body={"name": "team-b", "allowed_models": ["model-b"]},
                headers=ah,
            )
            expect(ct2 in (200, 201) and isinstance(team_b, dict) and team_b.get("id"), f"create team-b: {ct2} {team_b!r}")

            cm1, _, _ = http_json(
                port,
                "POST",
                f"/api/teams/{team_a['id']}/members",
                body={"user_id": u_alice["id"], "role": "member"},
                headers=ah,
            )
            expect(cm1 in (200, 201), f"add alice to team-a: {cm1}")
            cm2, _, _ = http_json(
                port,
                "POST",
                f"/api/teams/{team_b['id']}/members",
                body={"user_id": u_bob["id"], "role": "member"},
                headers=ah,
            )
            expect(cm2 in (200, 201), f"add bob to team-b: {cm2}")

            cla, _, login_alice = http_json(
                port, "POST", "/api/auth/login", body={"email": "alice@local", "password": "alice-secret-pw"}
            )
            expect(cla == 200 and isinstance(login_alice, dict) and login_alice.get("token"), f"alice login failed: {cla} {login_alice!r}")
            clb, _, login_bob = http_json(
                port, "POST", "/api/auth/login", body={"email": "bob@local", "password": "bob-secret-pw"}
            )
            expect(clb == 200 and isinstance(login_bob, dict) and login_bob.get("token"), f"bob login failed: {clb} {login_bob!r}")
            alice_h = {"Authorization": f"Bearer {login_alice['token']}"}
            bob_h = {"Authorization": f"Bearer {login_bob['token']}"}

            # Issue a virtual key for Team A
            ck, _, vk = http_json(
                port,
                "POST",
                "/api/virtual-keys",
                body={"team_id": team_a["id"], "name": "team-a-key"},
                headers=ah,
            )
            expect(
                ck in (200, 201) and isinstance(vk, dict) and vk.get("id") and vk.get("key"),
                f"create virtual key failed: {ck} {vk!r}",
            )

            if mode == "teams_rbac":
                # Non-admin member cannot create users
                cu_deny, _, _ = http_json(
                    port,
                    "POST",
                    "/api/users",
                    body={"email": "x@local", "password": "pw", "role": "member"},
                    headers=bob_h,
                )
                expect(cu_deny == 403, f"member creating user expected 403, got {cu_deny}")
                # Bob cannot see Team A's keys when listing
                cl_bob, _, bob_keys = http_json(port, "GET", "/api/virtual-keys", headers=bob_h)
                expect(cl_bob == 200 and isinstance(bob_keys, dict), f"bob list keys: {cl_bob} {bob_keys!r}")
                bob_key_ids = [k.get("id") for k in bob_keys.get("keys", [])]
                expect(vk["id"] not in bob_key_ids, "Bob could see Team A's key!")
                # Alice CAN see Team A's key
                cl_alice, _, alice_keys = http_json(port, "GET", "/api/virtual-keys", headers=alice_h)
                expect(cl_alice == 200 and isinstance(alice_keys, dict), f"alice list keys: {cl_alice} {alice_keys!r}")
                expect(vk["id"] in [k.get("id") for k in alice_keys.get("keys", [])], "Alice missing Team A's key")
                # Bob CANNOT revoke Team A's key
                cd_bob, _, _ = http_json(port, "DELETE", f"/api/virtual-keys/{vk['id']}", headers=bob_h)
                expect(cd_bob == 403, f"Bob revoking Team A key expected 403, got {cd_bob}")
                return

            if mode == "virtual_keys":
                # Missing Authorization header -> 401
                c_noauth, _, _ = http_json(
                    port,
                    "POST",
                    "/v1/chat/completions",
                    body={"model": "model-a", "messages": []},
                )
                expect(c_noauth == 401, f"missing key expected 401, got {c_noauth}")
                # Disallowed model for Team A -> 403
                c_forbid, _, _ = http_json(
                    port,
                    "POST",
                    "/v1/chat/completions",
                    body={"model": "model-b", "messages": []},
                    headers={"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c_forbid == 403, f"disallowed model expected 403, got {c_forbid}")
                # Allowed model streams SSE cleanly!
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as stream:
                    body = send(stream, "vk-stream", stream=True, model="model-a", auth=vk["key"])
                    expect(select.select([upstream], [], [], TIMEOUT)[0], "authorized SSE did not reach upstream")
                    with upstream.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        receive_request(peer, upstream, body)
                        peer.sendall(STREAM_HEAD + FIRST)
                        expect(until(stream, FIRST) == STREAM_HEAD + FIRST, "bad SSE chunk")
                        peer.sendall(LAST)
                        peer.shutdown(socket.SHUT_WR)
                        expect(complete(stream) == LAST, "bad SSE end")
                # Revoke key
                crev, _, _ = http_json(port, "DELETE", f"/api/virtual-keys/{vk['id']}", headers=ah)
                expect(crev in (200, 204), f"revoke failed: {crev}")
                # Subsequent request with revoked key -> 401
                c_revoked, _, _ = http_json(
                    port,
                    "POST",
                    "/v1/chat/completions",
                    body={"model": "model-a", "messages": []},
                    headers={"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c_revoked == 401, f"revoked key expected 401, got {c_revoked}")
                return

            if mode == "audit_persist":
                # Issue a second active key, revoke the first, then check audit logs
                ck2, _, vk2 = http_json(
                    port,
                    "POST",
                    "/api/virtual-keys",
                    body={"team_id": team_a["id"], "name": "team-a-active"},
                    headers=ah,
                )
                expect(ck2 in (200, 201) and vk2.get("key"), f"create vk2: {ck2}")
                crev, _, _ = http_json(port, "DELETE", f"/api/virtual-keys/{vk['id']}", headers=ah)
                expect(crev in (200, 204), f"revoke vk: {crev}")
                ca, _, logs = http_json(port, "GET", "/api/governance/audit-logs", headers=ah)
                expect(ca == 200 and isinstance(logs, dict), f"audit logs failed: {ca} {logs!r}")
                entries = logs.get("logs", [])
                expect(
                    any(
                        e.get("actor") == "admin@local" and "revoke" in str(e.get("action", "")).lower()
                        for e in entries
                    ),
                    f"audit log missing attributed revoke event: {entries!r}",
                )
                # Save values to verify AFTER restart!
                revoked_secret = vk["key"]
                active_secret = vk2["key"]

        # --- FULL SERVER RESTART with same --state directory ---
        if mode == "audit_persist":
            with running(alias=aliases, extra_args=("--state", state_dir)) as (
                upstream2,
                port2,
                _,
            ):
                # Admin can still log in after restart
                c_relogin, _, relogin = http_json(
                    port2,
                    "POST",
                    "/api/auth/login",
                    body={"email": "admin@local", "password": "correct-horse-battery"},
                )
                expect(c_relogin == 200 and relogin.get("token"), f"re-login after restart failed: {c_relogin}")
                ah2 = {"Authorization": f"Bearer {relogin['token']}"}
                # Audit logs persisted
                ca2, _, logs2 = http_json(port2, "GET", "/api/governance/audit-logs", headers=ah2)
                expect(
                    ca2 == 200 and len(logs2.get("logs", [])) >= 1,
                    f"audit logs lost after restart: {logs2!r}",
                )
                # Revoked key is STILL rejected
                c_rev, _, _ = http_json(
                    port2,
                    "POST",
                    "/v1/chat/completions",
                    body={"model": "model-a", "messages": []},
                    headers={"Authorization": f"Bearer {revoked_secret}"},
                )
                expect(c_rev == 401, f"revoked key accepted after restart: {c_rev}")
                # Active key STILL works for model-a
                with socket.create_connection(("127.0.0.1", port2), timeout=TIMEOUT) as c:
                    answer(upstream2, c, "after-restart-ok", model="model-a", auth=active_secret)


# --- Milestone 4: Usage Accounting, Request Budgets & Embedded Admin UI ---


def m4_checks(mode):
    aliases = "model-a,model-b"
    with tempfile.TemporaryDirectory(prefix="gw-m4-") as state_dir:
        with running(alias=aliases, extra_args=("--state", state_dir)) as (
            upstream,
            port,
            _,
        ):
            if mode == "admin_ui":
                code, hdrs, body = http_req(port, "GET", "/admin")
                expect(code == 200, f"GET /admin expected 200, got {code}")
                ctype = hdrs.get("content-type", "").lower()
                expect("text/html" in ctype, f"GET /admin expected text/html, got {ctype!r}")
                text = body.decode("utf-8", errors="replace").lower()
                expect(
                    "<html" in text and "/api/auth/login" in text and "/api/virtual-keys" in text,
                    "admin HTML UI missing expected login/key management wiring",
                )
                return

            if mode == "usage_budget":
                admin_tok = bootstrap_and_login(port)
                ah = {"Authorization": f"Bearer {admin_tok}"}
                ct, _, team_a = http_json(
                    port, "POST", "/api/teams", body={"name": "team-a", "allowed_models": ["model-a"]}, headers=ah
                )
                expect(ct in (200, 201) and isinstance(team_a, dict) and team_a.get("id"), f"failed to create team-a: {ct} {team_a!r}")
                ck, _, vk = http_json(
                    port,
                    "POST",
                    "/api/virtual-keys",
                    body={"team_id": team_a["id"], "name": "capped-key", "max_requests": 2},
                    headers=ah,
                )
                expect(ck in (200, 201) and isinstance(vk, dict) and vk.get("key") and vk.get("id"), f"failed to create capped key: {ck} {vk!r}")
                for i in range(2):
                    with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                        answer(upstream, c, f"req-{i}", model="model-a", auth=vk["key"])
                # 3rd request MUST hit 429 budget exceeded
                c429, _, _ = http_json(
                    port,
                    "POST",
                    "/v1/chat/completions",
                    body={"model": "model-a", "messages": []},
                    headers={"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c429 == 429, f"over-budget request expected 429, got {c429}")
                # Usage endpoint reports >= 2 requests for the key
                cu, _, usage = http_json(port, "GET", "/api/governance/usage", headers=ah)
                expect(cu == 200 and isinstance(usage, dict), f"usage endpoint failed: {cu} {usage!r}")
                entries = usage.get("usage", [])
                rec = next((e for e in entries if e.get("key_id") == vk["id"]), None)
                expect(rec and rec.get("requests", 0) == 2, f"expected 2 recorded requests, got {entries!r}")


# --- Milestone 5: Deploy Flags, Remote Upstream, Model Rewrite & vk_blood_ Prefix ---


def m5_checks(mode):
    with socket.socket() as upstream:
        upstream.bind(ADDR)
        upstream.listen(16)
        upstream.settimeout(TIMEOUT)
        up_port = upstream.getsockname()[1]

        # Pick a free fixed port to test --listen 127.0.0.1:<port>
        with socket.socket() as probe_sock:
            probe_sock.bind(ADDR)
            fixed_port = probe_sock.getsockname()[1]

        models_spec = "ryzen/mistral-5-nano=mistral-5-nano,ryzen/qwen4=qwen4,plain-model"
        with tempfile.TemporaryDirectory(prefix="gw-m5-") as state_dir:
            cmd = [
                "./proxy",
                "--listen",
                f"127.0.0.1:{fixed_port}",
                "--upstream",
                f"127.0.0.1:{up_port}",
                "--models",
                models_spec,
                "--state",
                state_dir,
            ]
            with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
                try:
                    expect(select.select([proc.stdout], [], [], TIMEOUT)[0], "no port advertised for --listen")
                    advertised = int(proc.stdout.readline(16))
                    expect(advertised == fixed_port, f"expected bound port {fixed_port}, got {advertised}")

                    if mode == "deploy_flags":
                        c_h, _, h = http_json(fixed_port, "GET", "/health")
                        expect(c_h == 200 and isinstance(h, dict) and h.get("status") == "ok", f"bad /health: {c_h} {h!r}")
                        c_m, _, m = http_json(fixed_port, "GET", "/v1/models")
                        expect(c_m == 200 and isinstance(m, dict), f"bad /v1/models: {c_m} {m!r}")
                        ids = [x.get("id") for x in m.get("data", []) if isinstance(x, dict)]
                        expect(
                            ids == ["ryzen/mistral-5-nano", "ryzen/qwen4", "plain-model"],
                            f"expected public model aliases, got {ids!r}",
                        )
                        return

                    admin_tok = bootstrap_and_login(fixed_port)
                    ah = {"Authorization": f"Bearer {admin_tok}"}
                    ct, _, team = http_json(
                        fixed_port,
                        "POST",
                        "/api/teams",
                        body={"name": "prod", "allowed_models": ["ryzen/mistral-5-nano", "plain-model"]},
                        headers=ah,
                    )
                    expect(ct in (200, 201) and isinstance(team, dict) and team.get("id"), f"create team failed: {ct} {team!r}")
                    ck, _, vk = http_json(
                        fixed_port,
                        "POST",
                        "/api/virtual-keys",
                        body={"team_id": team["id"], "name": "blood-prod-key"},
                        headers=ah,
                    )
                    expect(ck in (200, 201) and isinstance(vk, dict) and vk.get("key"), f"create vk failed: {ck} {vk!r}")

                    if mode == "key_prefix":
                        expect(
                            str(vk["key"]).startswith("vk_blood_"),
                            f"virtual key must start with 'vk_blood_', got {vk['key']!r}",
                        )
                        return

                    if mode == "model_rewrite":
                        # 1. Requesting the raw upstream name (not exposed as public alias) must be rejected (404/403)
                        c_raw, _, _ = http_json(
                            fixed_port,
                            "POST",
                            "/v1/chat/completions",
                            body={"model": "mistral-5-nano", "messages": [{"role": "user", "content": "hi"}]},
                            headers={"Authorization": f"Bearer {vk['key']}"},
                        )
                        expect(c_raw in (403, 404), f"unexposed raw upstream model should be denied, got {c_raw}")

                        # 2. Requesting mapped public alias rewrites top-level "model" -> "mistral-5-nano" for upstream!
                        req_payload = {
                            "model": "ryzen/mistral-5-nano",
                            "stream": True,
                            "messages": [{"role": "user", "content": "λ keep ryzen/mistral-5-nano in content"}],
                        }
                        raw_body = json.dumps(req_payload, ensure_ascii=False).encode("utf-8")
                        with socket.create_connection(("127.0.0.1", fixed_port), timeout=TIMEOUT) as caller:
                            caller.settimeout(TIMEOUT)
                            caller.sendall(
                                CHAT
                                + b"\r\nHost: gateway.example.test\r\nAuthorization: Bearer "
                                + vk["key"].encode()
                                + b"\r\nContent-Type: application/json\r\nContent-Length: "
                                + str(len(raw_body)).encode()
                                + b"\r\n\r\n"
                                + raw_body
                            )
                            expect(select.select([upstream], [], [], TIMEOUT)[0], "rewritten request did not reach upstream")
                            with upstream.accept()[0] as peer:
                                peer.settimeout(TIMEOUT)
                                head, payload = until(peer, b"\r\n\r\n").split(b"\r\n\r\n", 1)
                                lines = head.split(b"\r\n")
                                expect(lines[0] == CHAT, f"wrong upstream line: {lines[0]!r}")
                                hdrs = {}
                                for line in lines[1:]:
                                    k, v = line.split(b":", 1)
                                    hdrs[k.strip().lower()] = v.strip()
                                cl = int(hdrs[b"content-length"])
                                while len(payload) < cl:
                                    extra = peer.recv(8192)
                                    expect(extra, "incomplete rewritten body")
                                    payload += extra
                                expect(len(payload) == cl, "Content-Length mismatch on rewritten body")
                                parsed = json.loads(payload.decode("utf-8"))
                                expect(
                                    parsed.get("model") == "mistral-5-nano",
                                    f"expected upstream model 'mistral-5-nano', got {parsed.get('model')!r}",
                                )
                                expect(
                                    parsed["messages"][0]["content"] == "λ keep ryzen/mistral-5-nano in content",
                                    f"message content was corrupted during rewrite: {parsed!r}",
                                )
                                peer.sendall(STREAM_HEAD + FIRST + LAST)
                                peer.shutdown(socket.SHUT_WR)
                                expect(complete(caller) == STREAM_HEAD + FIRST + LAST, "stream response corrupted")
                finally:
                    proc.stdout.close()
                    if proc.poll() is None:
                        proc.kill()
                    proc.wait()


# --- Milestone 6: Frontier Review Fixes (16 MiB body, strict RBAC, Argon2id, session TTL, poll reuse) ---


def m6_checks(mode):
    aliases = "model-a,model-b"
    if mode == "large_body":
        with tempfile.TemporaryDirectory(prefix="gw-m6-lb-") as state_dir:
            with running(alias=aliases, extra_args=("--state", state_dir)) as (
                upstream,
                port,
                _,
            ):
                admin_tok = bootstrap_and_login(port)
                ah = {"Authorization": f"Bearer {admin_tok}"}
                ct, _, team = http_json(
                    port, "POST", "/api/teams", body={"name": "big", "allowed_models": ["model-a"]}, headers=ah
                )
                expect(ct in (200, 201) and team.get("id"), f"create team failed: {ct}")
                ck, _, vk = http_json(
                    port, "POST", "/api/virtual-keys", body={"team_id": team["id"], "name": "big-key"}, headers=ah
                )
                expect(ck in (200, 201) and vk.get("key"), f"create key failed: {ck}")

                # 1. 260 KiB chat completion body MUST succeed (far above old 64 KiB cap)
                big_text = "λ-" + ("a" * 260000)
                body = json.dumps(
                    {"model": "model-a", "messages": [{"role": "user", "content": big_text}]},
                    ensure_ascii=False,
                ).encode("utf-8")
                expect(len(body) > 260000, "test body too small")
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                    caller.settimeout(TIMEOUT)
                    caller.sendall(
                        CHAT
                        + b"\r\nHost: local\r\nAuthorization: Bearer "
                        + vk["key"].encode()
                        + b"\r\nContent-Type: application/json\r\nContent-Length: "
                        + str(len(body)).encode()
                        + b"\r\n\r\n"
                        + body
                    )
                    expect(select.select([upstream], [], [], TIMEOUT)[0], "260 KiB request did not reach upstream")
                    with upstream.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        head, payload = until(peer, b"\r\n\r\n").split(b"\r\n\r\n", 1)
                        hdrs = {}
                        for line in head.split(b"\r\n")[1:]:
                            k, v = line.split(b":", 1)
                            hdrs[k.strip().lower()] = v.strip()
                        cl = int(hdrs[b"content-length"])
                        while len(payload) < cl:
                            chunk = peer.recv(16384)
                            expect(chunk, "truncated 260 KiB body at upstream")
                            payload += chunk
                        expect(payload == body, "260 KiB body corrupted in transit")
                        reply = b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}'
                        peer.sendall(reply)
                        peer.shutdown(socket.SHUT_WR)
                        expect(complete(caller) == reply, "260 KiB reply mismatch")

                # 2. Content-Length > 16 MiB must be rejected with 413 Payload Too Large
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as caller:
                    caller.settimeout(TIMEOUT)
                    caller.sendall(
                        CHAT
                        + b"\r\nHost: local\r\nAuthorization: Bearer "
                        + vk["key"].encode()
                        + b"\r\nContent-Length: 16777217\r\n\r\n"
                    )
                    code, _, _ = parse_http(complete(caller))
                    expect(code == 413, f"expected 413 for >16 MiB body, got {code}")
        return

    if mode == "rbac_strict":
        with tempfile.TemporaryDirectory(prefix="gw-m6-rbac-") as state_dir:
            with running(alias=aliases, extra_args=("--state", state_dir)) as (_, port, _):
                admin_tok = bootstrap_and_login(port)
                ah = {"Authorization": f"Bearer {admin_tok}"}
                _, _, u_alice = http_json(
                    port, "POST", "/api/users", body={"email": "alice@local", "password": "alice-pw-long", "role": "member"}, headers=ah
                )
                _, _, u_bob = http_json(
                    port, "POST", "/api/users", body={"email": "bob@local", "password": "bob-pw-long", "role": "member"}, headers=ah
                )
                _, _, team_a = http_json(
                    port, "POST", "/api/teams", body={"name": "secret-team-a", "allowed_models": ["model-a"]}, headers=ah
                )
                _, _, team_b = http_json(
                    port, "POST", "/api/teams", body={"name": "team-b", "allowed_models": ["model-b"]}, headers=ah
                )
                http_json(port, "POST", f"/api/teams/{team_a['id']}/members", body={"user_id": u_alice["id"], "role": "member"}, headers=ah)
                http_json(port, "POST", f"/api/teams/{team_b['id']}/members", body={"user_id": u_bob["id"], "role": "member"}, headers=ah)
                _, _, lb = http_json(port, "POST", "/api/auth/login", body={"email": "bob@local", "password": "bob-pw-long"})
                bob_h = {"Authorization": f"Bearer {lb['token']}"}

                # Bob must ONLY see Team B in GET /api/teams (never Team A)
                ct_bob, _, bob_teams = http_json(port, "GET", "/api/teams", headers=bob_h)
                expect(ct_bob == 200 and isinstance(bob_teams, dict), f"bob GET /api/teams failed: {ct_bob}")
                bob_team_ids = [t.get("id") for t in bob_teams.get("teams", [])]
                expect(team_b["id"] in bob_team_ids and team_a["id"] not in bob_team_ids, f"team leak to Bob: {bob_teams!r}")

                # Admin sees BOTH teams
                ct_adm, _, adm_teams = http_json(port, "GET", "/api/teams", headers=ah)
                adm_team_ids = [t.get("id") for t in adm_teams.get("teams", [])]
                expect(ct_adm == 200 and team_a["id"] in adm_team_ids and team_b["id"] in adm_team_ids, f"admin missing teams: {adm_teams!r}")

                # Bob MUST get 403 on GET /api/governance/audit-logs
                ca_bob, _, _ = http_json(port, "GET", "/api/governance/audit-logs", headers=bob_h)
                expect(ca_bob == 403, f"non-admin GET /api/governance/audit-logs expected 403, got {ca_bob}")

                # Admin gets 200 on GET /api/governance/audit-logs
                ca_adm, _, logs = http_json(port, "GET", "/api/governance/audit-logs", headers=ah)
                expect(ca_adm == 200 and len(logs.get("logs", [])) >= 1, f"admin audit logs failed: {ca_adm}")
        return

    if mode == "argon2_auth":
        with tempfile.TemporaryDirectory(prefix="gw-m6-kdf-") as state_dir:
            with running(alias=aliases, extra_args=("--state", state_dir)) as (_, port, _):
                admin_tok = bootstrap_and_login(port)
                ah = {"Authorization": f"Bearer {admin_tok}"}
                state_path = Path(state_dir) / "state.json"
                expect(state_path.is_file(), "state.json missing")
                raw = state_path.read_text(encoding="utf-8")
                expect("correct-horse-battery" not in raw, "plaintext password in state.json")
                st = json.loads(raw)
                users = st.get("users", [])
                expect(len(users) == 1, f"expected 1 user, got {users!r}")
                ph = str(users[0].get("password_hash", ""))
                expect(ph.startswith("argon2id$"), f"password_hash must use argon2id$ prefix, got {ph!r}")
                sessions = st.get("sessions", [])
                expect(len(sessions) >= 1 and int(sessions[0].get("expires_at", 0)) > 0, f"session missing positive expires_at: {sessions!r}")

                # Stateful mode MUST reject a model not in gateway's configured --models even if listed on a team!
                _, _, team = http_json(
                    port, "POST", "/api/teams", body={"name": "unconf", "allowed_models": ["model-a", "not-configured"]}, headers=ah
                )
                _, _, vk = http_json(
                    port, "POST", "/api/virtual-keys", body={"team_id": team["id"], "name": "k"}, headers=ah
                )
                c404, _, _ = http_json(
                    port,
                    "POST",
                    "/v1/chat/completions",
                    body={"model": "not-configured", "messages": [{"role": "user", "content": "hi"}]},
                    headers={"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c404 == 404, f"unconfigured model in stateful mode expected 404, got {c404}")
        return


# --- Milestone 8: Multi-Upstream Config, Routing & Automatic Failover ---


def m8_checks(mode):
    if mode == "multi_upstream_config":
        with socket.socket() as probe:
            probe.bind(ADDR)
            fixed_port = probe.getsockname()[1]
        with socket.socket() as up1, socket.socket() as up2:
            up1.bind(ADDR); up1.listen(16); up1.settimeout(TIMEOUT)
            up2.bind(ADDR); up2.listen(16); up2.settimeout(TIMEOUT)
            p1, p2 = up1.getsockname()[1], up2.getsockname()[1]
            with tempfile.TemporaryDirectory(prefix="gw-m8-cfg-") as td:
                state_dir = str(Path(td) / "state")
                cfg_path = Path(td) / "gateway.json"
                cfg_path.write_text(json.dumps({
                    "listen": f"127.0.0.1:{fixed_port}",
                    "state_dir": state_dir,
                    "upstreams": [
                        {"name": "u1", "addr": f"127.0.0.1:{p1}"},
                        {"name": "u2", "addr": f"127.0.0.1:{p2}"},
                    ],
                    "routes": [
                        {"model": "prov1/alpha", "targets": [{"upstream": "u1", "model": "alpha"}]},
                        {"model": "prov2/beta", "targets": [{"upstream": "u2", "model": "beta"}]},
                    ],
                }))
                with subprocess.Popen(["./proxy", "--config", str(cfg_path)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
                    try:
                        expect(select.select([proc.stdout], [], [], TIMEOUT)[0], "no port advertised for --config")
                        expect(int(proc.stdout.readline(16)) == fixed_port, "wrong bound port for --config")
                        cm, _, md = http_json(fixed_port, "GET", "/v1/models")
                        expect(cm == 200 and [x["id"] for x in md.get("data", [])] == ["prov1/alpha", "prov2/beta"], f"bad models: {md!r}")
                        tok = bootstrap_and_login(fixed_port)
                        ah = {"Authorization": f"Bearer {tok}"}
                        cp, _, provs = http_json(fixed_port, "GET", "/api/providers", headers=ah)
                        expect(cp == 200 and isinstance(provs, dict) and len(provs.get("upstreams", [])) == 2, f"bad /api/providers: {cp} {provs!r}")
                        _, _, team = http_json(fixed_port, "POST", "/api/teams", body={"name": "t", "allowed_models": ["prov1/alpha", "prov2/beta"]}, headers=ah)
                        _, _, vk = http_json(fixed_port, "POST", "/api/virtual-keys", body={"team_id": team["id"], "name": "k"}, headers=ah)
                        # Route 1 hits up1 only
                        with socket.create_connection(("127.0.0.1", fixed_port), timeout=TIMEOUT) as c1:
                            send(c1, "to-u1", model="prov1/alpha", auth=vk["key"])
                            expect(select.select([up1], [], [], TIMEOUT)[0], "prov1/alpha did not hit u1")
                            expect(not select.select([up2], [], [], 0.05)[0], "prov1/alpha wrongly hit u2")
                            with up1.accept()[0] as peer:
                                peer.settimeout(TIMEOUT)
                                raw = until(peer, b"\r\n\r\n")
                                _, pl = raw.split(b"\r\n\r\n", 1)
                                cl = next(int(l.split(b":", 1)[1]) for l in raw.split(b"\r\n\r\n")[0].split(b"\r\n")[1:] if l.lower().startswith(b"content-length:"))
                                while len(pl) < cl:
                                    pl += peer.recv(4096)
                                expect(json.loads(pl)["model"] == "alpha", f"expected rewritten alpha: {pl!r}")
                                peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nu1")
                                peer.shutdown(socket.SHUT_WR)
                                expect(complete(c1).endswith(b"u1"), "bad u1 reply")
                        # Route 2 hits up2 only
                        with socket.create_connection(("127.0.0.1", fixed_port), timeout=TIMEOUT) as c2:
                            send(c2, "to-u2", model="prov2/beta", auth=vk["key"])
                            expect(select.select([up2], [], [], TIMEOUT)[0], "prov2/beta did not hit u2")
                            with up2.accept()[0] as peer:
                                peer.settimeout(TIMEOUT)
                                raw = until(peer, b"\r\n\r\n")
                                _, pl = raw.split(b"\r\n\r\n", 1)
                                cl = next(int(l.split(b":", 1)[1]) for l in raw.split(b"\r\n\r\n")[0].split(b"\r\n")[1:] if l.lower().startswith(b"content-length:"))
                                while len(pl) < cl:
                                    pl += peer.recv(4096)
                                expect(json.loads(pl)["model"] == "beta", f"expected rewritten beta: {pl!r}")
                                peer.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nu2")
                                peer.shutdown(socket.SHUT_WR)
                                expect(complete(c2).endswith(b"u2"), "bad u2 reply")
                    finally:
                        proc.stdout.close()
                        if proc.poll() is None:
                            proc.kill()
                        proc.wait()
        return

    if mode in ("failover_offline", "failover_503"):
        with socket.socket() as probe:
            probe.bind(ADDR)
            fixed_port = probe.getsockname()[1]
        with socket.socket() as primary, socket.socket() as backup:
            primary.bind(ADDR)
            if mode == "failover_503":
                primary.listen(8); primary.settimeout(TIMEOUT)
            p_prim = primary.getsockname()[1]
            if mode == "failover_offline":
                primary.close()
            backup.bind(ADDR); backup.listen(8); backup.settimeout(TIMEOUT)
            p_back = backup.getsockname()[1]
            with tempfile.TemporaryDirectory(prefix="gw-m8-fo-") as td:
                cfg_path = Path(td) / "gateway.json"
                cfg_path.write_text(json.dumps({
                    "listen": f"127.0.0.1:{fixed_port}",
                    "upstreams": [
                        {"name": "primary", "addr": f"127.0.0.1:{p_prim}"},
                        {"name": "backup", "addr": f"127.0.0.1:{p_back}"},
                    ],
                    "routes": [
                        {
                            "model": "ryzen/chat",
                            "targets": [
                                {"upstream": "primary", "model": "prim-m"},
                                {"upstream": "backup", "model": "back-m"},
                            ],
                        }
                    ],
                }))
                with subprocess.Popen(["./proxy", "--config", str(cfg_path)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
                    try:
                        expect(select.select([proc.stdout], [], [], TIMEOUT)[0], "no port advertised")
                        expect(int(proc.stdout.readline(16)) == fixed_port, "wrong port")
                        with socket.create_connection(("127.0.0.1", fixed_port), timeout=TIMEOUT) as caller:
                            send(caller, "fo", stream=(mode == "failover_503"), model="ryzen/chat")
                            if mode == "failover_503":
                                expect(select.select([primary], [], [], TIMEOUT)[0], "primary never tried")
                                with primary.accept()[0] as p1:
                                    p1.settimeout(TIMEOUT)
                                    until(p1, b"\r\n\r\n")
                                    p1.sendall(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 4\r\nConnection: close\r\n\r\nbusy")
                                    p1.shutdown(socket.SHUT_WR)
                            expect(select.select([backup], [], [], TIMEOUT)[0], f"failover never reached backup in {mode}")
                            with backup.accept()[0] as p2:
                                p2.settimeout(TIMEOUT)
                                raw = until(p2, b"\r\n\r\n")
                                _, pl = raw.split(b"\r\n\r\n", 1)
                                cl = next(int(l.split(b":", 1)[1]) for l in raw.split(b"\r\n\r\n")[0].split(b"\r\n")[1:] if l.lower().startswith(b"content-length:"))
                                while len(pl) < cl:
                                    pl += p2.recv(4096)
                                expect(json.loads(pl)["model"] == "back-m", f"backup did not receive back-m: {pl!r}")
                                if mode == "failover_503":
                                    p2.sendall(STREAM_HEAD + FIRST + LAST)
                                    p2.shutdown(socket.SHUT_WR)
                                    expect(complete(caller) == STREAM_HEAD + FIRST + LAST, "failover SSE corrupted")
                                else:
                                    reply = b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\nConnection: close\r\n\r\nbackup-ok"
                                    p2.sendall(reply)
                                    p2.shutdown(socket.SHUT_WR)
                                    expect(complete(caller) == reply, "failover reply corrupted")
                    finally:
                        proc.stdout.close()
                        if proc.poll() is None:
                            proc.kill()
                        proc.wait()
        return


# --- Milestone 9: Token Accounting, RPM Rate Limits & Request Logs ---


def m9_checks(mode):
    aliases = "model-a,model-b"
    with tempfile.TemporaryDirectory(prefix="gw-m9-") as state_dir:
        with running(alias=aliases, extra_args=("--state", state_dir)) as (upstream, port, _):
            admin_tok = bootstrap_and_login(port)
            ah = {"Authorization": f"Bearer {admin_tok}"}
            _, _, u_bob = http_json(port, "POST", "/api/users", body={"email": "bob@local", "password": "bob-secret-pw", "role": "member"}, headers=ah)
            _, _, ta = http_json(port, "POST", "/api/teams", body={"name": "ta", "allowed_models": ["model-a"]}, headers=ah)
            _, _, tb = http_json(port, "POST", "/api/teams", body={"name": "tb", "allowed_models": ["model-b"]}, headers=ah)
            http_json(port, "POST", f"/api/teams/{tb['id']}/members", body={"user_id": u_bob["id"], "role": "member"}, headers=ah)
            _, _, lb = http_json(port, "POST", "/api/auth/login", body={"email": "bob@local", "password": "bob-secret-pw"})
            bob_h = {"Authorization": f"Bearer {lb['token']}"}

            if mode == "token_accounting":
                ck, _, vk = http_json(
                    port, "POST", "/api/virtual-keys",
                    body={"team_id": ta["id"], "name": "tok-key", "max_tokens": 25}, headers=ah,
                )
                expect(ck in (200, 201) and vk.get("key"), f"create tok-key: {ck} {vk!r}")
                # 1. Non-streaming response reporting 10 prompt + 5 completion = 15 total tokens
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                    body = send(c, "tok1", model="model-a", auth=vk["key"])
                    expect(select.select([upstream], [], [], TIMEOUT)[0], "tok1 missing")
                    with upstream.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        receive_request(peer, upstream, body)
                        payload = b'{"choices":[{"text":"ok"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}'
                        reply = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + str(len(payload)).encode() + b"\r\nConnection: close\r\n\r\n" + payload
                        peer.sendall(reply)
                        peer.shutdown(socket.SHUT_WR)
                        expect(complete(c) == reply, "tok1 reply changed")
                # 2. SSE streaming response reporting 6 prompt + 4 completion = 10 total tokens (cumulative 25 == max_tokens!)
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                    body = send(c, "tok2", stream=True, model="model-a", auth=vk["key"])
                    expect(select.select([upstream], [], [], TIMEOUT)[0], "tok2 missing")
                    with upstream.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        receive_request(peer, upstream, body)
                        sse_usage = b'data: {"choices":[],"usage":{"prompt_tokens":6,"completion_tokens":4,"total_tokens":10}}\n\ndata: [DONE]\n\n'
                        peer.sendall(STREAM_HEAD + FIRST + sse_usage)
                        peer.shutdown(socket.SHUT_WR)
                        expect(complete(c) == STREAM_HEAD + FIRST + sse_usage, "tok2 stream changed")
                # 3. Verify usage totals (16 prompt, 9 completion, 25 total)
                cu, _, udata = http_json(port, "GET", "/api/governance/usage", headers=ah)
                rec = next((e for e in udata.get("usage", []) if e.get("key_id") == vk["id"]), None)
                expect(
                    cu == 200 and rec and rec.get("prompt_tokens") == 16 and rec.get("completion_tokens") == 9 and rec.get("total_tokens") == 25,
                    f"expected 16/9/25 token totals, got {udata!r}",
                )
                # 4. 3rd request hits max_tokens=25 -> 429!
                c429, _, _ = http_json(
                    port, "POST", "/v1/chat/completions",
                    body={"model": "model-a", "messages": []},
                    headers={"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c429 == 429, f"over max_tokens expected 429, got {c429}")
                return

            if mode == "rpm_limit":
                ck, _, vk = http_json(
                    port, "POST", "/api/virtual-keys",
                    body={"team_id": ta["id"], "name": "rpm-key", "rpm_limit": 2}, headers=ah,
                )
                expect(ck in (200, 201) and vk.get("key"), f"create rpm-key: {ck}")
                for i in range(2):
                    with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                        answer(upstream, c, f"rpm-{i}", model="model-a", auth=vk["key"])
                c429, _, _ = http_json(
                    port, "POST", "/v1/chat/completions",
                    body={"model": "model-a", "messages": []},
                    headers={"Authorization": f"Bearer {vk['key']}"},
                )
                expect(c429 == 429, f"over rpm_limit expected 429, got {c429}")
                return

            if mode == "request_logs":
                _, _, vk = http_json(port, "POST", "/api/virtual-keys", body={"team_id": ta["id"], "name": "log-key"}, headers=ah)
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                    body = send(c, "logged", model="model-a", auth=vk["key"])
                    expect(select.select([upstream], [], [], TIMEOUT)[0], "logged req missing")
                    with upstream.accept()[0] as peer:
                        peer.settimeout(TIMEOUT)
                        receive_request(peer, upstream, body)
                        payload = b'{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":7,"total_tokens":10}}'
                        reply = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + str(len(payload)).encode() + b"\r\nConnection: close\r\n\r\n" + payload
                        peer.sendall(reply)
                        peer.shutdown(socket.SHUT_WR)
                        complete(c)
                cl_adm, _, adm_logs = http_json(port, "GET", "/api/governance/logs", headers=ah)
                entries = adm_logs.get("logs", []) if isinstance(adm_logs, dict) else []
                expect(
                    cl_adm == 200 and any(e.get("model") == "model-a" and e.get("total_tokens") == 10 and e.get("team_id") == ta["id"] for e in entries),
                    f"admin missing request log entry: {adm_logs!r}",
                )
                # Bob (Team B) MUST NOT see Team A's request logs!
                cl_bob, _, bob_logs = http_json(port, "GET", "/api/governance/logs", headers=bob_h)
                bob_entries = bob_logs.get("logs", []) if isinstance(bob_logs, dict) else []
                expect(
                    cl_bob == 200 and not any(e.get("team_id") == ta["id"] for e in bob_entries),
                    f"Team A request logs leaked to Bob: {bob_logs!r}",
                )
                return


# --- Milestone 10: User/Key Lifecycle & Upgraded Tabbed Admin Console ---


def m10_checks(mode):
    aliases = "model-a,model-b"
    with tempfile.TemporaryDirectory(prefix="gw-m10-") as state_dir:
        with running(alias=aliases, extra_args=("--state", state_dir)) as (upstream, port, _):
            if mode == "admin_console_v2":
                code, hdrs, body = http_req(port, "GET", "/admin")
                expect(code == 200 and "text/html" in hdrs.get("content-type", "").lower(), f"bad /admin: {code}")
                text = body.decode("utf-8", errors="replace")
                for marker in (
                    "/api/auth/login",
                    "/api/auth/change-password",
                    "/api/users",
                    "/api/teams",
                    "/api/virtual-keys",
                    "/api/providers",
                    "/api/governance/logs",
                    "/api/governance/usage",
                    "/api/governance/audit-logs",
                ):
                    expect(marker in text, f"admin console missing {marker}")
                expect("http://" not in text and "https://" not in text, "admin console must not reference external URLs")
                return

            admin_tok = bootstrap_and_login(port)
            ah = {"Authorization": f"Bearer {admin_tok}"}
            _, _, u_alice = http_json(port, "POST", "/api/users", body={"email": "alice@local", "password": "old-alice-password", "role": "member"}, headers=ah)
            _, _, u_bob = http_json(port, "POST", "/api/users", body={"email": "bob@local", "password": "bob-password-123", "role": "member"}, headers=ah)
            _, _, ta = http_json(port, "POST", "/api/teams", body={"name": "ta", "allowed_models": ["model-a"]}, headers=ah)
            _, _, tb = http_json(port, "POST", "/api/teams", body={"name": "tb", "allowed_models": ["model-b"]}, headers=ah)
            http_json(port, "POST", f"/api/teams/{ta['id']}/members", body={"user_id": u_alice["id"], "role": "member"}, headers=ah)
            http_json(port, "POST", f"/api/teams/{tb['id']}/members", body={"user_id": u_bob["id"], "role": "member"}, headers=ah)

            if mode == "user_lifecycle":
                _, _, la = http_json(port, "POST", "/api/auth/login", body={"email": "alice@local", "password": "old-alice-password"})
                alice_h = {"Authorization": f"Bearer {la['token']}"}
                # Wrong current password rejected
                c_bad, _, _ = http_json(port, "POST", "/api/auth/change-password", body={"current_password": "nope", "new_password": "new-alice-password"}, headers=alice_h)
                expect(c_bad in (400, 401, 403), f"wrong current_password should fail, got {c_bad}")
                # Valid password change succeeds
                c_ok, _, _ = http_json(port, "POST", "/api/auth/change-password", body={"current_password": "old-alice-password", "new_password": "new-alice-password"}, headers=alice_h)
                expect(c_ok == 200, f"change-password failed: {c_ok}")
                # Old password fails, new password succeeds
                expect(http_json(port, "POST", "/api/auth/login", body={"email": "alice@local", "password": "old-alice-password"})[0] == 401, "old password still worked")
                c_new, _, la2 = http_json(port, "POST", "/api/auth/login", body={"email": "alice@local", "password": "new-alice-password"})
                expect(c_new == 200 and la2.get("token"), f"login with new password failed: {c_new}")
                alice_h2 = {"Authorization": f"Bearer {la2['token']}"}
                # Admin disables Alice
                c_dis, _, _ = http_json(port, "PUT", f"/api/users/{u_alice['id']}/status", body={"disabled": True}, headers=ah)
                expect(c_dis == 200, f"disable user failed: {c_dis}")
                # Disabled Alice cannot login or use existing session
                expect(http_json(port, "POST", "/api/auth/login", body={"email": "alice@local", "password": "new-alice-password"})[0] in (401, 403), "disabled user logged in")
                expect(http_json(port, "GET", "/api/auth/me", headers=alice_h2)[0] in (401, 403), "disabled user session still active")
                # Admin re-enables Alice
                expect(http_json(port, "PUT", f"/api/users/{u_alice['id']}/status", body={"disabled": False}, headers=ah)[0] == 200, "re-enable failed")
                expect(http_json(port, "POST", "/api/auth/login", body={"email": "alice@local", "password": "new-alice-password"})[0] == 200, "re-enabled user login failed")
                return

            if mode == "key_rotation":
                _, _, lb = http_json(port, "POST", "/api/auth/login", body={"email": "bob@local", "password": "bob-password-123"})
                bob_h = {"Authorization": f"Bearer {lb['token']}"}
                _, _, vk = http_json(port, "POST", "/api/virtual-keys", body={"team_id": ta["id"], "name": "rot-key"}, headers=ah)
                old_secret = vk["key"]
                # Bob cannot rotate Team A's key
                c_bob, _, _ = http_json(port, "POST", f"/api/virtual-keys/{vk['id']}/rotate", headers=bob_h)
                expect(c_bob == 403, f"Bob rotating Team A key expected 403, got {c_bob}")
                # Admin rotates Team A's key
                c_rot, _, rot = http_json(port, "POST", f"/api/virtual-keys/{vk['id']}/rotate", headers=ah)
                expect(c_rot == 200 and isinstance(rot, dict) and str(rot.get("key", "")).startswith("vk_blood_") and rot["key"] != old_secret, f"rotate failed: {c_rot} {rot!r}")
                # Old key immediately rejected with 401
                expect(http_json(port, "POST", "/v1/chat/completions", body={"model": "model-a", "messages": []}, headers={"Authorization": f"Bearer {old_secret}"})[0] == 401, "old key worked after rotation")
                # New key succeeds!
                with socket.create_connection(("127.0.0.1", port), timeout=TIMEOUT) as c:
                    answer(upstream, c, "rotated-ok", model="model-a", auth=rot["key"])
                # Audit log records key.rotate
                _, _, logs = http_json(port, "GET", "/api/governance/audit-logs", headers=ah)
                expect(any("rotate" in str(e.get("action", "")).lower() for e in logs.get("logs", [])), f"missing key.rotate audit entry: {logs!r}")
                return


def check(mode):
    if mode == "route":
        route()
    elif mode == "errors":
        with exchange(offline=True) as (caller, _, _):
            local_status(caller, b"502")
        proxy(mode)
    elif mode in ("repeat", "parallel", "recovery", "slow_clients"):
        lifecycle(mode)
    elif mode in ("length", "chunked", "exact_length", "idle_rst"):
        framed(mode)
    elif mode in ("health", "models", "multi_model", "embeddings"):
        m2_checks(mode)
    elif mode in ("accounts_auth", "teams_rbac", "virtual_keys", "audit_persist"):
        m3_checks(mode)
    elif mode in ("usage_budget", "admin_ui"):
        m4_checks(mode)
    elif mode in ("deploy_flags", "key_prefix", "model_rewrite"):
        m5_checks(mode)
    elif mode in ("large_body", "rbac_strict", "argon2_auth"):
        m6_checks(mode)
    elif mode in ("multi_upstream_config", "failover_offline", "failover_503"):
        m8_checks(mode)
    elif mode in ("token_accounting", "rpm_limit", "request_logs"):
        m9_checks(mode)
    elif mode in ("user_lifecycle", "key_rotation", "admin_console_v2"):
        m10_checks(mode)
    else:
        proxy(mode)


if __name__ == "__main__":
    try:
        check(sys.argv[1])
    except (ValueError, OSError, KeyError, TypeError, subprocess.TimeoutExpired) as error:
        print(f"{sys.argv[1]} check failed: {error}", file=sys.stderr)
        sys.exit(10)
