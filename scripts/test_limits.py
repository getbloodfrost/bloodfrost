"""Loopback acceptance checks for scoped limits. Run with --binary /path/to/bloodfrost."""

import argparse
from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from integration_test import http_json, start_gateway


class Upstream(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["content-length"])))
        body = b'{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}'
        if request.get("user") == "hold":
            self.server.waiting.set()
            assert self.server.resume.wait(timeout=8)
        if request.get("user") == "missing":
            body = b'{"choices":[]}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def check(binary: Path, driver: str):
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as up:
        up.waiting = threading.Event()
        up.resume = threading.Event()
        threading.Thread(target=up.serve_forever, daemon=True).start()
        cfg = Path(td) / "config.json"
        cfg.write_text(json.dumps({
            "storage": {"driver": driver}, "state_dir": td,
            "upstreams": [{"name": "local", "addr": f"127.0.0.1:{up.server_port}"}],
            "routes": [{"model": name, "targets": [{"upstream": "local", "model": name}],
                        "input_cost_per_1m_usd": price, "output_cost_per_1m_usd": price}
                       for name, price in (("chat", 5), ("unpriced", 0))],
        }))
        args = ["--config", str(cfg)]
        bundle = Path(td) / "bundle.json"
        bundle.write_text(json.dumps({"governance": {
            "customers": [{"id": "c", "name": "Shared", "budget_id": "dollars"}],
            "budgets": [{"id": "dollars", "max_limit": 0.0002, "reset_duration": "24h"}],
            "rate_limits": [{"id": "per-hour", "request_max_limit": 2, "request_reset_duration": "1h"}],
            "teams": [{"id": "team", "name": "Imported", "customer_id": "c",
                       "allowed_models": ["chat"], "rate_limit_id": "per-hour"}],
            "virtual_keys": [
                {"name": "legacy", "team_id": "team", "value": "sk-import-test",
                 "rate_limit": {"token_max_limit": 20, "token_reset_duration": "1m"}},
                {"name": "direct", "customer_id": "c", "value": "sk-parent-test", "allowed_models": ["chat"]},
            ],
        }}))
        importer = [binary, "import-bifrost", "--storage", driver, "--input", bundle, "--state", td]
        for extra in (["--dry-run"], []):
            report = json.loads(subprocess.check_output([*importer, *extra]))
            assert report["dry_run"] == bool(extra) and not report["skipped"], report
            assert report["imported"]["teams"] == 2 and report["imported"]["virtual_keys"] == 2
        creds = {"email": "operator@example.test", "password": "limits-password"}
        admin = {}

        def call(method, path, body=None, status=200, headers=None):
            code, _, data = http_json(port, method, path, body, admin if headers is None else headers)
            assert code == status, (path, code, status, data.get("error"))
            return data

        def login():
            admin["Authorization"] = "Bearer " + call("POST", "/api/auth/login", creds)["token"]

        def team(name, **options):
            return call("POST", "/api/teams", {
                "name": name, "allowed_models": ["chat", "unpriced"], **options,
            }, 201)["id"]

        def key(owner, limits=None):
            return call("POST", "/api/virtual-keys", {
                "name": "a", "team_id": owner, "limits": limits or [],
            }, 201)

        def chat(k, status=200, model="chat"):
            return call("POST", "/v1/chat/completions", {"model": model, "messages": [], "max_tokens": 1},
                        status, {"Authorization": "Bearer " + k["key"]})

        def blocked(k, reason):
            data = chat(k, 429)
            assert reason in str(data), data

        with start_gateway(binary, args) as (port, _):
            call("POST", "/api/auth/bootstrap", creds, 201)
            login()
            imported_key = {"key": "sk-import-test"}
            direct_key = {"key": "sk-parent-test"}
            call("POST", "/v1/responses", {"model": "chat", "max_output_tokens": 21}, 429,
                 {"Authorization": "Bearer sk-import-test"})
            chat(imported_key)
            blocked(imported_key, "window_token")
            chat(direct_key)
            blocked(direct_key, "window_cost")
            imported = next(t for t in call("GET", "/api/teams")["teams"] if t["name"] == "Imported")
            assert imported["limits"][0]["max_requests"] == 2
            assert imported["limit_usage"][0]["requests"] == 1, imported
            invalid = {"name": "bad", "allowed_models": ["chat"], "limits": [{"window_seconds": 0, "max_tokens": 1}]}
            call("POST", "/api/teams", invalid, 400)
            for windows in [[1, 1], [31536001], range(1, 10)]:
                invalid["limits"] = [{"window_seconds": w, "max_tokens": 1} for w in windows]
                call("POST", "/api/teams", invalid, 400)
            for rows in [[{"calendar": "year", "window_seconds": 5}],
                         [{"calendar": "month"}, {"calendar": "month"}], [{"calendar": "fiscal"}]]:
                invalid["limits"] = [{**row, "max_tokens": 1} for row in rows]
                call("POST", "/api/teams", invalid, 400)
            calendar_id = team("calendar", limits=[{"calendar": "month", "max_cost_microusd": 200},
                                                     {"calendar": "day", "max_requests": 5},
                                                     {"window_seconds": 86400, "max_requests": 3}])
            month_key = key(calendar_id, [{"calendar": "week", "max_requests": 1}])
            sibling = key(calendar_id)
            chat(month_key)
            blocked(month_key, "window_request")
            chat(sibling)
            blocked(sibling, "window_cost")
            current = next(t for t in call("GET", "/api/teams")["teams"] if t["id"] == calendar_id)
            midnight = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
            next_month = (midnight.replace(day=1) + timedelta(days=32)).replace(day=1)
            monthly, daily, rolling = current["limit_usage"]
            assert monthly["calendar"] == "month" and monthly["next_expiry_at"] == next_month.timestamp(), current
            assert daily["calendar"] == "day" and daily["next_expiry_at"] == (midnight + timedelta(days=1)).timestamp()
            assert rolling["window_seconds"] == 86400 and "calendar" not in rolling
            assert all(row["cost_microusd"] == 200 and row["requests"] == 2 for row in current["limit_usage"])
            parent = team("customer", limits=[{"window_seconds": 86400, "max_cost_microusd": 200}])
            a = team("child-one", parent_team_id=parent, limits=[{"window_seconds": 3600, "max_tokens": 20}])
            b = team("child-two", parent_team_id=parent)
            call("PATCH", f"/api/teams/{parent}", {"parent_team_id": a}, 400)
            ka, kb, kc = key(a), key(b), key(a)
            chat(ka, 403, "unpriced")
            excess = call("POST", "/v1/responses", {"model": "chat", "max_output_tokens": 41}, 429,
                          {"Authorization": "Bearer " + kb["key"]})
            assert "window_cost_exceeded" in str(excess), excess
            chat(ka)
            blocked(kc, "window_token")
            chat(kb)
            blocked(kb, "window_cost")
            # An in-flight sibling's estimate consumes the shared budget
            # even before the provider has produced its first byte.
            concurrent = team("in-flight", limits=[{"window_seconds": 600, "max_cost_microusd": 100}])
            ke, kf = key(concurrent), key(concurrent)
            with ThreadPoolExecutor(max_workers=1) as pool:
                slow = pool.submit(call, "POST", "/v1/chat/completions",
                                   {"model": "chat", "messages": [], "user": "hold"}, 200,
                                   {"Authorization": "Bearer " + ke["key"]})
                try:
                    assert up.waiting.wait(timeout=5)
                    blocked(kf, "window_cost")
                finally:
                    up.resume.set()
                slow.result(timeout=5)
            blocked(kf, "window_cost")
            missing = team("estimate", limits=[{"window_seconds": 600, "max_cost_microusd": 10}])
            kg = key(missing)
            call("POST", "/v1/chat/completions", {"model": "chat", "messages": [], "user": "missing"},
                 headers={"Authorization": "Bearer " + kg["key"]})
            blocked(kg, "window_cost")
            independent = team("outside")
            limits = [{"window_seconds": 60, "max_requests": 2}, {"window_seconds": 3600, "max_requests": 1}]
            kd = key(independent, limits)
            chat(kd)
            blocked(kd, "window_request")
            kd = call("POST", f"/api/virtual-keys/{kd['id']}/rotate")
            blocked(kd, "window_request")
            call("PATCH", f"/api/virtual-keys/{kd['id']}", {"limits": limits})
            blocked(kd, "window_request")
            call("PATCH", f"/api/virtual-keys/{kd['id']}", {"limits": [{"window_seconds": 10}]}, 400)
            teams = call("GET", "/api/teams")["teams"]
            assert next(t for t in teams if t["id"] == a)["parent_team_id"] == parent
            group = next(t for t in teams if t["id"] == parent)
            usage = group["limit_usage"][0]
            assert usage["cost_microusd"] == 200 and usage["requests"] == 2, usage
            assert usage["total_tokens"] == 40 and usage["next_expiry_at"] > 0
            keys = call("GET", "/api/virtual-keys")["keys"]
            current = next(k for k in keys if k["id"] == kd["id"])
            assert [row["requests"] for row in current["limit_usage"]] == [1, 1]
            call("DELETE", f"/api/teams/{parent}", status=409)
            member = {"email": "member@example.test", "password": "limits-password", "role": "member"}
            user = call("POST", "/api/users", member, 201)
            call("POST", f"/api/teams/{a}/members", {"user_id": user["id"], "role": "member"}, 201)
            session = {"Authorization": "Bearer " + call("POST", "/api/auth/login", member)["token"]}
            visible = call("GET", "/api/teams", headers=session)["teams"]
            assert len(visible) == 1 and visible[0]["id"] == a
            assert "limit_usage" not in visible[0] and "parent_team_id" not in visible[0]
            call("PATCH", f"/api/teams/{a}", {"limits": []}, 403, session)
            own = call("POST", "/api/virtual-keys", {"name": "own", "team_id": a, "limits": limits}, 201, session)
            call("PATCH", f"/api/virtual-keys/{own['id']}", {"limits": []}, 403, session)
            blocked(own, "window_token")
            call("PATCH", f"/api/virtual-keys/{kd['id']}", {"limits": []}, 403, session)
        with start_gateway(binary, args) as (port, _):
            login()
            blocked(month_key, "window_request")
            blocked(sibling, "window_cost")
            call("PATCH", f"/api/teams/{calendar_id}", {"limits": [{"calendar": "month", "max_cost_microusd": 300}]})
            chat(sibling)
            blocked(sibling, "window_cost")
            blocked(kb, "window_cost")
            blocked(kd, "window_request")
            call("PATCH", f"/api/virtual-keys/{kd['id']}", {"limits": []})
            chat(kd)
        up.shutdown()
        print(f"PASS scoped limits ({driver})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, required=True)
    binary = parser.parse_args().binary.resolve()
    for storage_driver in ("sqlite", "file"):
        check(binary, storage_driver)
