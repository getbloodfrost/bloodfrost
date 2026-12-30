"""Publish, invoke and roll back team prompts through a real gateway."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading

from integration_test import http_json, start_gateway

ROOT = "/api/prompt-repo/prompts"


class Upstream(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.path, data))
        response = json.dumps({"choices": [], "usage": {"total_tokens": 18, "prompt_tokens": 15,
                                                         "completion_tokens": 3}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(response)))
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(response)

    def log_message(self, *_):
        pass


def check(binary, driver):
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as up:
        up.calls = []
        threading.Thread(target=up.serve_forever, daemon=True).start()
        args = ["--upstream", f"127.0.0.1:{up.server_port}", "--models", "test,blocked",
                "--storage", driver, "--state", td, "--zero-log"]
        creds = {"email": "operator@example.test", "password": "prompt-password"}
        admin = {}

        def call(method, path, body=None, status=200, headers=None):
            code, hdr, data = http_json(port, method, path, body, admin if headers is None else headers)
            assert code == status, (path, code, status, (data or {}).get("error"))
            if path.startswith(ROOT) and code in (200, 201) and method != "DELETE":
                assert hdr["cache-control"] == "no-store"
            return data

        def team(name):
            return call("POST", "/api/teams", {"name": name, "allowed_models": ["test"]}, 201)["id"]

        def key(owner):
            record = call("POST", "/api/virtual-keys", {"name": "client", "team_id": owner,
                          "max_requests": 3}, 201)
            return {"x-bf-vk": record["key"]}

        with start_gateway(binary, args) as (port, _):
            call("POST", "/api/auth/bootstrap", creds, 201)
            token = call("POST", "/api/auth/login", creds)["token"]
            admin["Authorization"] = "Bearer " + token
            a, b = team("A"), team("B")
            auth, other = key(a), key(b)
            member = dict(creds, email="member@example.test")
            uid = call("POST", "/api/users", dict(member, role="member"), 201)["id"]
            call("POST", f"/api/teams/{a}/members", {"user_id": uid, "role": "member"}, 201)
            reader = {"Authorization": "Bearer " + call("POST", "/api/auth/login", member, headers={})["token"]}
            content = "⌘ {{name}} / {{topic}} / {{name}}"
            draft = call("POST", ROOT, {"name": "Brief", "content": content, "team_id": a}, 201)
            path = f"{ROOT}/{draft['id']}"
            assert call("GET", path, headers=reader) == draft
            deployment = path + "/deployment"
            run = f"/v1/prompts/{draft['id']}/chat/completions"
            payload = {"model": "test", "variables": {"name": "a\n\"{{topic}}", "topic": "π"},
                       "temperature": 0.3, "max_tokens": 12}
            publish = {"version": 1, "base_revision": 0}
            call("POST", run, payload, 404, auth)
            call("PUT", deployment, publish, 403, reader)
            call("PUT", deployment, publish, 401, auth)
            call("PUT", deployment, publish, 403, {"Cookie": "bf_session=" + token})
            call("PUT", deployment, dict(publish, version=2), 400)
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda _: http_json(port, "PUT", deployment, publish, admin), range(2)))
            assert sorted(r[0] for r in results) == [200, 409]
            live = call("GET", path)
            assert live["deployed_version"] == 1 and live["deployment_revision"] == 1
            call("POST", path + "/versions", {"base_version": 1, "content": "New draft"}, 201)
            assert call("GET", path + "/versions", headers=reader)["versions"] == call("GET", path)["versions"]
            call("GET", path, status=401, headers=auth)
            call("POST", run, payload, 401)
            call("POST", run, payload, 404, other)
            call("POST", run, dict(payload, model="blocked"), 403, auth)
            for change in ({"variables": {}}, {"variables": {"name": 1, "topic": "x"}},
                           {"variables": {"name": "x" * 32768, "topic": "x"}}, {"messages": []},
                           {"variables": dict(payload["variables"], unexpected="x")}):
                call("POST", run, dict(payload, **change), 400, auth)
            assert not up.calls
            call("POST", run, payload, headers=auth)
            endpoint, forwarded = up.calls[-1]
            assert endpoint == "/v1/chat/completions" and "variables" not in forwarded
            assert forwarded["messages"] == [{"role": "user", "content": '⌘ a\n"{{topic}} / π / a\n"{{topic}}'}]
            assert forwarded["temperature"] == 0.3 and forwarded["max_tokens"] == 12
            call("PUT", deployment, {"version": 2, "base_revision": 1})
        with start_gateway(binary, args) as (port, _):
            call("POST", run, {"model": "test"}, headers=auth)
            assert up.calls[-1][1]["messages"][0]["content"] == "New draft"
            call("PUT", deployment, {"version": 1, "base_revision": 2})
            call("POST", run, payload, headers=auth)
            assert up.calls[-1] == up.calls[0]
            call("POST", run, payload, 429, auth)
            assert len(up.calls) == 3

            # A separate key lets us exercise the rendered prompt's output reservation.
            limited = call("POST", "/api/virtual-keys", {"name": "options", "team_id": a,
                           "max_tokens": 256}, 201)
            client = {"x-bf-vk": limited["key"]}
            options = {
                "model": "test", "variables": payload["variables"], "temperature": 0.1, "top_p": 0.9,
                "max_completion_tokens": 30, "reasoning_effort": "low", "stream": False,
                "response_format": {"type": "json_schema", "json_schema": {
                    "name": "brief", "schema": {"type": "object", "properties": {"x": {"type": "string"}}}}},
                "stop": ["end", "⌘"], "user": "example-user",
            }
            call("POST", run, options, headers=client)
            expected = {k: v for k, v in options.items() if k != "variables"}
            expected["messages"] = forwarded["messages"]
            assert up.calls[-1] == ("/v1/chat/completions", expected)
            call("POST", run, dict(options, stop="end"), headers=client)
            assert up.calls[-1][1] == dict(expected, stop="end")
            call("POST", run, dict(options, max_completion_tokens=300), 429, client)
            call("POST", run, dict(payload, max_completion_tokens=1), 400, client)
            duplicate = json.dumps(payload)[:-1] + ', "stop": "a", "stop": "b"}'
            call("POST", run, duplicate, 400, client)
            for change in ({"max_tokens": 1}, {"max_completion_tokens": -1},
                           {"max_completion_tokens": 1.5}, {"max_completion_tokens": "30"},
                           {"reasoning_effort": True}, {"response_format": "json"},
                           {"response_format": []}, {"stop": 2}, {"stop": []}, {"stop": ["a", 1]},
                           {"stop": ["a"] * 5}, {"user": 7}, {"messages": []}):
                call("POST", run, dict(options, **change), 400, client)
            error = call("POST", run, dict(payload, private_field="secret-value"), 400, client)["error"]
            assert error["type"] == "invalid_prompt_input"
            assert "private_field" not in error["message"] and "secret-value" not in error["message"]
            assert all(name in error["message"] for name in options.keys() | {"max_tokens"})
            assert len(up.calls) == 5
            call("DELETE", path, status=409)
            call("PUT", deployment, {"version": 0, "base_revision": 3})
            call("POST", run, payload, 404, auth)
            call("DELETE", path)
            logs = call("GET", "/api/governance/audit-logs")["logs"]
            assert len([r for r in logs if r["action"] == "prompt.deploy"]) == 4
            assert "New draft" not in json.dumps(logs) and "{{topic}}" not in json.dumps(logs)
        print("PASS prompt deployments", driver)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, required=True)
    for storage_driver in ("sqlite", "file"):
        check(parser.parse_args().binary.resolve(), storage_driver)
