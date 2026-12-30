#!/usr/bin/env python3
"""Exercise the optional CLI with isolated contexts and a loopback gateway only."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import pty
import select
import subprocess
import sys
import tempfile
import threading

from integration_test import http_json, read_persisted_state_text, start_gateway


CLI = Path(__file__).resolve().parents[1] / "tools" / "bloodfrostctl.py"


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.path == "/v1/models" and getattr(self.server, "discover", False):
            data = b'{"data":[{"id":"resolved"}]}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.server.redirects.append(self.path)
        self.send_response(307)
        self.send_header("Location", self.server.destination)
        self.end_headers()

    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.path, payload, self.headers.get("Authorization")))
        self.send_response(200)
        if payload.get("stream"):
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            self.wfile.write(b'data: {"text":"first"}\n\n')
            self.wfile.flush()
            self.server.resume.wait(8)
            self.wfile.write(b"data: [DONE]\n\n")
        else:
            body = json.dumps({"model": payload["model"], "answer": "local"}).encode()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)


def check(binary: Path) -> None:
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Mock) as mock:
        root = Path(td)
        mock.calls, mock.redirects, mock.resume = [], [], threading.Event()
        worker = threading.Thread(target=mock.serve_forever, daemon=True)
        worker.start()
        creds = {"email": "operator@cli.test", "password": "cli-local-test-pass"}
        env = {k: v for k, v in os.environ.items() if not k.startswith("BLOODFROST_")}
        env.update(XDG_CONFIG_HOME=td, HOME=td, BLOODFROST_EMAIL=creds["email"],
                   BLOODFROST_PASSWORD=creds["password"])

        def call(*args, body=None, ok=True, **extra):
            data = body if isinstance(body, str) else json.dumps(body) if body is not None else ""
            proc = subprocess.run([sys.executable, CLI, *args], input=data, text=True, timeout=12,
                                  env={**env, **extra}, capture_output=True)
            assert (proc.returncode == 0) == ok, (args, proc.returncode, proc.stderr)
            assert creds["password"] not in proc.stdout + proc.stderr
            assert "Traceback" not in proc.stderr, proc.stderr
            if ok:
                return json.loads(proc.stdout)

        assert "/api/teams" in str(call("api", "list"))
        assert "responses" in str(call("api", "describe", "/api/teams"))
        for origin in ("http://example.test", "https://user:pass@example.test", "http://127.0.0.1:0",
                       "https://example.test/api", "https://example.test?key=x", "https://example.test#x"):
            call("context", "add", "bad", origin, ok=False)
        addr = f"127.0.0.1:{mock.server_port}"
        call("context", "add", "mock", f"http://{addr}")
        with start_gateway(binary, ["--state", str(root / "state"), "--upstream", addr,
                                    "--models", "chat=resolved"]) as (port, _):
            origin = f"http://127.0.0.1:{port}"
            env["BLOODFROST_URL"] = origin
            call("context", "add", "dev", origin)
            call("context", "use", "dev")
            assert call("context", "list")["current"] == "dev"
            assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
            sessions = json.loads(read_persisted_state_text(root / "state"))["sessions"]
            # A private terminal may supply the password instead of the environment.
            master, slave = pty.openpty()
            try:
                with subprocess.Popen([sys.executable, CLI, "teams", "list"], stdin=slave, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, start_new_session=True,
                                      env={**env, "BLOODFROST_PASSWORD": "", "BLOODFROST_URL": ""}) as prompt:
                    try:
                        assert select.select([prompt.stderr], [], [], 4)[0]
                        assert origin.encode() in os.read(prompt.stderr.fileno(), 1024)
                        os.write(master, (creds["password"] + "\n").encode())
                        out, err = prompt.communicate(timeout=6)
                        assert prompt.returncode == 0 and "teams" in json.loads(out)
                        assert creds["password"].encode() not in out + err
                        assert not select.select([master], [], [], 0)[0], "password echoed on terminal"
                    finally:
                        if prompt.poll() is None:
                            prompt.kill()
            finally:
                os.close(master)
                os.close(slave)
            assert "chat" in str(call("models", "list"))
            customer = call("customers", "create", body={"name": "Acme", "allowed_models": ["chat"]})
            team = call("teams", "create", body={"name": "Sales", "parent_team_id": customer["id"],
                                                 "allowed_models": ["chat"]})
            assert len(call("teams", "list")["teams"]) == 2
            assert [r["name"] for r in call("customers", "list")["teams"]] == ["Acme"]
            call("customers", "delete", str(team["id"]), ok=False)
            key = call("keys", "create", body={"team_id": team["id"], "name": "test-key"})
            env["BLOODFROST_VIRTUAL_KEY"] = key["key"]
            assert call("keys", "list")["keys"][0]["id"] == key["id"]
            assert call("keys", "update", str(key["id"]), body={"name": "renamed"})["name"] == "renamed"
            assert call("chat", "chat", body="hello")["answer"] == "local"
            assert call("quota")["requests"] == 1
            assert mock.calls[-1][1]["messages"][0]["content"] == "hello"
            assert call("infer", "/v1/embeddings", body={"model": "chat", "input": "hello"})["model"] == "resolved"
            assert all(auth is None for _, _, auth in mock.calls)
            with subprocess.Popen([sys.executable, CLI, "chat", "chat", "--stream"], env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
                proc.stdin.write(b"hello")
                proc.stdin.close()
                try:
                    assert select.select([proc.stdout], [], [], 4)[0], "CLI buffered first SSE event"
                    assert proc.stdout.readline() == b'data: {"text":"first"}\n'
                finally:
                    mock.resume.set()
                assert b"data: [DONE]" in proc.stdout.read()
                assert proc.wait(timeout=5) == 0
            assert len(call("logs", "-q", "limit=2")["logs"]) == 2
            assert call("analytics", "-q", "group_by=model")["summary"]["requests"] == 3
            assert call("providers")["upstreams"]
            mock.discover = True
            assert call("providers", "models", "default")["models"] == ["resolved"]
            mock.discover = False
            prompt = call("prompts", "create", body={"name": "Test", "team_id": team["id"], "content": "Hi {{name}}"})
            pid = str(prompt["id"])
            assert call("prompts", "list")["prompts"] == [prompt]
            assert call("prompts", "get", pid) == prompt
            assert call("prompts", "append", pid, body={"base_version": 1, "content": "Draft"})["versions"][-1]["version"] == 2
            assert call("prompts", "deploy", pid, "1", "--revision", "0")["deployment_revision"] == 1
            call("prompts", "deploy", pid, "2", "--revision", "0", ok=False)
            assert call("prompts", "run", pid, body={"model": "chat", "variables": {"name": "team"}},
                        BLOODFROST_EMAIL="", BLOODFROST_PASSWORD="")["answer"] == "local"
            assert mock.calls[-1][1]["messages"][0]["content"] == "Hi team"
            assert call("prompts", "stop", pid, "--revision", "1")["deployed_version"] == 0
            call("prompts", "delete", pid)
            assert not call("prompts", "list")["prompts"]
            assert call("api", "request", "GET", "/api/teams")["teams"]
            support = call("api", "request", "POST", "/api/teams",
                           body={"name": "Support", "allowed_models": ["chat"]})
            assert support["name"] == "Support"
            call("teams", "delete", str(support["id"]))
            rotated = call("keys", "rotate", str(key["id"]))
            assert rotated["key"] != key["key"]
            call("keys", "revoke", str(rotated["id"]))
            call("api", "request", "GET", "/api/no-such-operation", ok=False)
            call("teams", "list", BLOODFROST_PASSWORD="wrong", ok=False)
            assert json.loads(read_persisted_state_text(root / "state"))["sessions"] == sessions
            call("teams", "list", BLOODFROST_URL="", ok=False)
            call("models", "list", BLOODFROST_URL="", ok=False)
            call("--context", "mock", "teams", "list", ok=False)
            call("--context", "mock", "models", "list", ok=False)
            assert not mock.redirects
            for path in ("//other.test/api/teams", "https://other.test/api", "/api/../v1/models",
                         "/api/%2e%2e/test", "/api/teams?x=y", "/v1/models", "/api/teams\\bad"):
                call("api", "request", "GET", path, ok=False)
            mock.destination = origin + "/v1/models"
            call("--context", "mock", "models", "list", BLOODFROST_URL=f"http://{addr}",
                 BLOODFROST_VIRTUAL_KEY="mock-test-key", ok=False)
            assert mock.redirects == ["/v1/models"]
            saved = (root / "bloodfrost" / "contexts.json").read_text()
            assert key["key"] not in saved and creds["password"] not in saved and creds["email"] not in saved
            assert json.loads(saved) == {"current": "dev", "contexts": {"mock": f"http://{addr}", "dev": origin}}
            call("context", "remove", "mock")
            assert "mock" not in call("context", "list")["contexts"]
        mock.shutdown()
        worker.join()
        print("PASS CLI contexts, origin isolation, redirects, SSE, inference, management and OpenAPI discovery")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    check(parser.parse_args().binary.resolve())
