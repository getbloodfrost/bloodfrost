#!/usr/bin/env python3
"""Exercise scoped MCP discovery and dispatch through the release gateway."""

import argparse
import json
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from integration_test import http_json, start_gateway


def verify(binary: Path) -> None:
    calls = []
    endless_pages = threading.Event()
    uri = "docs://manual/chapter%201?lang=fr#Résumé"
    link = {"type": "resource_link", "uri": uri, "name": "manual", "_meta": {"uri": uri}}
    embedded = {"type": "resource", "resource": {"uri": "docs://extra", "text": uri}}
    ordinary = {"type": "text", "text": json.dumps(link), "_meta": {"resource": embedded}}

    class Upstream(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_):
            pass

        def do_POST(self):
            assert not self.headers.get("Authorization")
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            method, params = req["method"], req["params"]
            calls.append((self.path, method, params))
            response = {"jsonrpc": "2.0", "id": req["id"]}
            if method == "resources/list":
                response["result"] = {"resources": [{"uri": uri, "name": "manual", "mimeType": "text/plain"}]}
            elif method == "resources/read":
                assert params in ({"uri": uri}, {"uri": "docs://extra"})
                response["result"] = {"contents": [{**params, "text": self.path}], "_meta": {"ok": True}}
            elif method == "prompts/list":
                if params.get("cursor") == "more" and not endless_pages.is_set():
                    response["result"] = {"prompts": [{"name": "more"}]}
                else:
                    response["result"] = {"prompts": [{"name": "ask__doc", "arguments": [{"name": "topic"}]}],
                                          "nextCursor": "more"}
            elif method == "prompts/get":
                if params["name"] == "missing":
                    response["error"] = {"code": -32602, "message": "no prompt"}
                else:
                    assert params == {"name": "ask__doc", "arguments": {"topic": "one"}}
                    blocks = [{"type": "text", "text": self.path}, link, embedded, ordinary]
                    response["result"] = {"messages": [{"role": "user", "content": block} for block in blocks],
                                          "_meta": link}
            elif method == "tools/list":
                response["result"] = {"tools": [{"name": "echo", "inputSchema": {"type": "object"}}]}
            else:
                assert method == "tools/call" and params == {"name": "echo", "arguments": {}}
                response["result"] = {"content": [{"type": "text", "text": self.path}, link, embedded, ordinary],
                                      "structuredContent": link, "_meta": embedded}
            raw = json.dumps(response).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        address = f"127.0.0.1:{server.server_port}"
        cfg = Path(td) / "config.json"
        cfg.write_text(json.dumps({
            "state_dir": td,
            "mcp_servers": [{"name": "docs", "addr": address, "path": "/first", "prefix": "doc"},
                            {"name": "other", "addr": address, "path": "/second", "allowed_teams": ["name:ops"]}],
        }))
        try:
            with start_gateway(binary, ["--config", str(cfg)]) as (port, _):
                credentials = {"email": "operator@example.test", "password": "test-mcp-password"}
                assert http_json(port, "POST", "/api/auth/bootstrap", credentials)[0] == 201
                session = http_json(port, "POST", "/api/auth/login", credentials)[2]["token"]
                admin = {"Authorization": f"Bearer {session}"}
                keys = []
                for group in ("ops", "sales"):
                    team = http_json(port, "POST", "/api/teams",
                                     {"name": group, "allowed_models": ["mcp:docs", "mcp:other"]}, admin)[2]
                    for name in (("general", "limited") if group == "ops" else ("general",)):
                        key = {"team_id": team["id"], "name": name}
                        if name == "limited":
                            key["allowed_models"] = ["mcp:docs"]
                        keys.append(http_json(port, "POST", "/api/virtual-keys", key, admin)[2]["key"])

                def rpc(method, who=0, expected=200, **params):
                    req = {"jsonrpc": "2.0", "id": "request-42", "method": method, "params": params}
                    headers = {"Authorization": "Bearer " + keys[who]}
                    status, _, reply = http_json(port, "POST", "/mcp", req, headers)
                    assert status == expected, (method, status, reply)
                    if status == 200:
                        assert reply["id"] == req["id"]
                        return reply

                capabilities = rpc("initialize")["result"]["capabilities"]
                assert capabilities.keys() >= {"tools", "prompts", "resources"}, capabilities
                entries = rpc("resources/list")["result"]["resources"]
                assert len(entries) == 2 and entries[0]["uri"] != entries[1]["uri"]
                for entry, path in zip(entries, ("/first", "/second")):
                    assert entry["uri"].startswith("bloodfrost://mcp/") and entry["mimeType"] == "text/plain"
                    read = rpc("resources/read", uri=entry["uri"])["result"]
                    assert read == {"contents": [{"uri": entry["uri"], "text": path}], "_meta": {"ok": True}}
                prompts = rpc("prompts/list")["result"]["prompts"]
                assert [p["name"] for p in prompts] == ["doc__ask__doc", "doc__more", "other__ask__doc", "other__more"]
                assert prompts[0]["arguments"] == [{"name": "topic"}]
                get = rpc("prompts/get", name=prompts[2]["name"], arguments={"topic": "one"})
                assert get["result"]["messages"][0]["content"]["text"] == "/second"
                assert get["result"]["_meta"] == link
                tool = rpc("tools/call", name="other__echo")["result"]
                assert tool["structuredContent"] == link and tool["_meta"] == embedded
                for blocks in (tool["content"], [msg["content"] for msg in get["result"]["messages"]]):
                    assert blocks[1] == {**link, "uri": entries[1]["uri"]}
                    extra = blocks[2]["resource"]["uri"]
                    assert extra.startswith("bloodfrost://mcp/") and extra != entries[1]["uri"]
                    assert blocks[2]["resource"]["text"] == uri and blocks[3] == ordinary
                    for target, raw in ((blocks[1]["uri"], uri), (extra, "docs://extra")):
                        result = rpc("resources/read", uri=target)["result"]
                        assert result["contents"] == [{"uri": target, "text": "/second"}]
                        assert calls[-1] == ("/second", "resources/read", {"uri": raw})
                assert rpc("prompts/get", name="doc__missing")["error"]["message"] == "no prompt"
                for who in (1, 2):
                    before = len(calls)
                    assert rpc("resources/list", who)["result"]["resources"] == entries[:1]
                    assert rpc("prompts/list", who)["result"]["prompts"] == prompts[:2]
                    assert all(path == "/first" for path, _, _ in calls[before:])
                    before = len(calls)
                    rpc("resources/read", who, 403, uri=entries[1]["uri"])
                    rpc("resources/read", who, 403, uri=tool["content"][2]["resource"]["uri"])
                    rpc("prompts/get", who, 403, name=prompts[2]["name"])
                    assert rpc("resources/read", who, uri=uri)["error"]["code"] == -32602
                    assert rpc("prompts/get", who, name="unknown__test")["error"]["code"] == -32602
                    assert rpc("prompts/get", who, name="doc__ask__doc", arguments={"topic": 5})["error"]["code"] == -32602
                    assert len(calls) == before
                assert rpc("tools/list", 1)["result"]["tools"][0]["name"] == "doc__echo"
                assert rpc("tools/call", 1, name="doc__echo")["result"]["content"][0]["text"] == "/first"
                endless_pages.set()
                before = len(calls)
                assert rpc("prompts/list", 1)["error"]["code"] == -32603
                assert len(calls) - before == 16
                logs = http_json(port, "GET", "/api/governance/logs?limit=50", headers=admin)[2]["logs"]
                assert {"mcp:resources/list", "mcp:resources/read", "mcp:prompts/list", "mcp:prompts/get"} <= {
                    line["model"] for line in logs
                }
        finally:
            server.shutdown()
            worker.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True, type=Path)
    verify(parser.parse_args().binary.resolve())
    print("PASS MCP catalog")
