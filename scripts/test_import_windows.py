"""Check exported budget ownership, skip reports and live gateway enforcement."""

import argparse
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import tempfile
import threading

from integration_test import http_json, start_gateway
from test_limits import Upstream


def check(binary: Path, driver: str):
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as up:
        threading.Thread(target=up.serve_forever, daemon=True).start()
        config = Path(td) / "config.json"
        config.write_text(json.dumps({
            "storage": {"driver": driver}, "state_dir": td,
            "upstreams": [{"name": "local", "addr": f"127.0.0.1:{up.server_port}"}],
            "routes": [{"model": "chat", "targets": [{"upstream": "local", "model": "chat"}],
                        "input_cost_per_1m_usd": 5, "output_cost_per_1m_usd": 5}],
        }))
        bundle = Path(td) / "export.json"

        def budget(name, amount, duration="1d", **owner):
            return {"id": name, "max_limit": amount / 1e6, "reset_duration": duration, **owner}

        def key(name, **options):
            return {"name": name, "id": name, "value": "sk-fixture-" + name, **options}

        bundle.write_text(json.dumps({"governance": {
            "customers": [{"id": "shared", "name": "Org", "calendar_aligned": True}],
            "teams": [{"id": "shared", "customer_id": "shared", "name": "Sales", "allowed_models": ["chat"]}],
            "budgets": [budget("parent", 300, "24h", customer_id="shared"),
                        budget("aligned-parent", 300, "1M", customer_id="shared", calendar_aligned=None),
                        budget("row-week", 450, "1w", customer_id="shared", calendar_aligned=False),
                        budget("row-day", 200, "1d", virtual_key_id="a", calendar_aligned=True),
                        budget("row-month", 500, "1M", virtual_key_id="a", calendar_aligned=True),
                        budget("invalid-alignment", 1, "1d", virtual_key_id="a", calendar_aligned="true"),
                        budget("fiscal", 1, "1Q", customer_id="shared", reset_config={"quarter_start_month": 2}),
                        budget("annual", 800, "1Y", virtual_key_id="b"),
                        budget("team-hour", 200, "1h", team_id="shared"),
                        budget("team-day", 900, team_id="shared"),
                        budget("key-week", 100, "1w", virtual_key_id="a"),
                        budget("less-strict", 500, "7d", virtual_key_id="a"),
                        budget("wrong-owner", 1, team_id="absent"),
                        budget("orphan", 1), budget("provider", 1, provider_config_id="pc"),
                        budget("model", 1, model_config_id="mc"),
                        budget("ambiguous", 1, team_id="shared", customer_id="shared")],
            "rate_limits": [{"id": name, "request_max_limit": 8, "request_reset_duration": "1h"}
                            for name in ("active", "unused", "provider-rate")],
            "model_configs": [{"id": "mc", "rate_limit_id": "active"}],
            "provider_configs": [{"id": "other", "budget_id": "parent"}],
            "virtual_keys": [
                key("a", team_id="shared", rate_limit_id="active", calendar_aligned=False,
                    budget={"reset_duration": "1Q", "max_limit": 0.01, "calendar_aligned": True},
                    provider_configs=[{"id": "pc", "provider": "dummy", "rate_limit_id": "provider-rate"}]),
                key("b", team_id="shared", calendar_aligned=True,
                    rate_limit={"token_max_limit": 300, "token_reset_duration": "1w",
                                "request_max_limit": 5, "request_reset_duration": "1d"}),
                key("no-grants", customer_id="shared"),
                key("direct", customer_id="shared", allowed_models=["chat"]),
            ],
        }}))
        importer = [binary, "import-bifrost", "--storage", driver, "--input", bundle, "--state", td]
        original = bundle.read_text()
        bundle.write_text(json.dumps({"governance": {
            "budgets": {}, "rate_limits": "invalid",
            "teams": [{"id": "test", "name": "Trial", "allowed_models": ["chat"], "rate_limit_id": 45}],
            "virtual_keys": [key("broken-ref", team_id="test", budget_id=12, rate_limit_id=False)],
        }}))
        preview = json.loads(subprocess.check_output([*importer, "--dry-run"]))
        assert {"governance/budgets", "governance/rate_limits", "Trial/rate_limit_id",
                "broken-ref/budget_id", "broken-ref/rate_limit_id"} <= {row["name"] for row in preview["skipped"]}, preview
        bundle.write_text(original)
        for extra in (["--dry-run"], []):
            report = json.loads(subprocess.check_output([*importer, *extra]))
            skipped = report["skipped"]
            assert "sk-fixture" not in str(report)
            assert report["imported"]["teams"] == 2 and report["imported"]["virtual_keys"] == 3, report
            for name in ("invalid-alignment", "fiscal", "wrong-owner", "orphan", "provider", "model", "ambiguous", "unused", "provider-rate",
                         "no-grants"):
                assert any(item["name"] == name for item in skipped), (name, report)
            assert any("provider-rate" in s["reason"] and "provider" in s["kind"] for s in skipped), report
            assert any("active" in s["reason"] and s["kind"] == "model_policy" for s in skipped), report
            assert any("parent" in s["reason"] and s["kind"] == "provider_policy" for s in skipped), report
            assert not {"row-month", "row-day", "row-week", "parent", "team-hour", "team-day", "key-week", "less-strict", "active"}.intersection(
                s["name"] for s in skipped), report
        with start_gateway(binary, ["--config", str(config)]) as (port, _):
            creds = {"email": "operator@local.example", "password": "limits-password"}
            assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
            token = http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
            admin = {"Authorization": "Bearer " + token}
            teams = http_json(port, "GET", "/api/teams", headers=admin)[2]["teams"]
            parent = next(t for t in teams if t["name"] == "customer:Org")
            assert parent["limits"][0]["window_seconds"] == 86400 and "calendar" not in parent["limits"][0]
            assert parent["limits"][1]["calendar"] == "month", parent
            assert parent["limits"][2]["window_seconds"] == 604800 and "calendar" not in parent["limits"][2]
            keys = http_json(port, "GET", "/api/virtual-keys", headers=admin)[2]["keys"]
            overridden = next(k for k in keys if k["name"] == "a")
            assert {(r["calendar"], r["max_cost_microusd"]) for r in overridden["limits"] if "calendar" in r} == {
                ("quarter", 10000), ("day", 200), ("month", 500)}, overridden
            aligned = next(k for k in keys if k["name"] == "b")
            assert {r["calendar"] for r in aligned["limits"]} == {"day", "week", "year"}, aligned
            sales = next(t for t in teams if t["name"] == "Sales")
            assert {(r["window_seconds"], r["max_cost_microusd"]) for r in sales["limits"]} == {
                (3600, 200), (86400, 900)}, teams

            def chat(name, expected):
                code, _, data = http_json(port, "POST", "/v1/chat/completions", {"model": "chat", "messages": []},
                                           {"Authorization": "Bearer sk-fixture-" + name})
                assert code == expected, (name, code, data)
                if expected == 429:
                    assert data["error"]["type"] == "window_cost_exceeded", data

            chat("no-grants", 401)
            for name in ("a", "b", "direct"):
                chat(name, 200)
                chat(name, 429)
        again = json.loads(subprocess.check_output([*importer, "--dry-run"]))
        assert {"parent", "team-hour", "team-day", "key-week", "active"}.issubset(
            item["name"] for item in again["skipped"]), again
        up.shutdown()
        print(f"PASS {driver} imported key, team and customer budgets, linked policies and skip diagnostics")


def check_nested(binary: Path, driver: str):
    def spend(duration, micros, **fields):
        return {"reset_duration": duration, "max_limit": micros / 1e6, **fields}

    def rate(duration, requests):
        return {"request_reset_duration": duration, "request_max_limit": requests}

    def key(name, **options):
        return {"name": name, "id": name, "value": "sk-fixture-" + name, "team_id": "sales", **options}

    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as up:
        threading.Thread(target=up.serve_forever, daemon=True).start()
        config = Path(td) / "config.json"
        config.write_text(json.dumps({
            "storage": {"driver": driver}, "state_dir": td,
            "upstreams": [{"name": "local", "addr": f"127.0.0.1:{up.server_port}"}],
            "routes": [{"model": "chat", "targets": [{"upstream": "local", "model": "chat"}],
                        "input_cost_per_1m_usd": 5, "output_cost_per_1m_usd": 5}],
        }))
        bundle = Path(td) / "nested.json"
        bundle.write_text(json.dumps({"governance": {
            "customers": [
                {"id": "corp", "name": "Corp", "calendar_aligned": True,
                 "budgets": [spend("1M", 400, customer_id="corp"), spend("1M", 300)],
                 "rate_limits": [rate("1d", 5)]},
                {"id": "broken", "name": "BadCustomer", "calendar_aligned": "yes", "budgets": [spend("1d", 100)]},
            ],
            "teams": [
                {"id": "sales", "name": "Sales", "customer_id": "corp", "allowed_models": ["chat"],
                 "budgets": [spend("2h", 200, team_id="sales"), spend("1d", 1, team_id="other"),
                             spend("1d", 1, virtual_key_id="sales"), spend("3h", 1, team_id="sales", customer_id="corp"),
                             None, spend("3h", 1, calendar_aligned=1)],
                 "rate_limits": [rate("2h", 10), rate("120m", 8)]},
                {"id": "ops", "name": "Ops", "customer_id": "corp", "allowed_models": ["chat"],
                 "budget": spend("1d", 1, team_id="sales"), "rate_limits": "bad-array"},
                {"id": "invalid", "name": "BadTeam", "calendar_aligned": 1, "budgets": [spend("1d", 100)]},
                {"id": "lost", "name": "Lost", "customer_id": "broken", "allowed_models": ["chat"]},
            ],
            "rate_limits": [{"id": "catalog", **rate("1m", 2), "token_max_limit": 60, "token_reset_duration": "1h"}],
            "virtual_keys": [
                key("single", budget=spend("1h", 300), budgets=[spend("60m", 100), spend("1h", 200)]),
                key("rpm", rate_limit=rate("1m", 5), rate_limit_id="catalog",
                    rate_limits=[rate("60s", 1), rate("1m", 4), {"token_max_limit": 90, "token_reset_duration": "60m"}]),
                key("other"),
                key("ops", team_id="ops"),
                key("overflow", team_id="ops", rate_limits=[rate(f"{n}h", 10) for n in range(1, 10)] + [
                    {"token_max_limit": 9, "token_reset_duration": "10h"}, rate("1h", 2), "bad-rate",
                    {**rate("2h", 3), "token_max_limit": "x", "token_reset_duration": "1h"}],
                    budgets=[spend("12h", 1), spend("1h", 600)]),
                key("bad-key", calendar_aligned="true", rate_limits=[rate("1d", 1)]),
                key("lost-key", team_id="lost"),
            ],
        }}))
        importer = [binary, "import-bifrost", "--storage", driver, "--input", bundle, "--state", td]
        for extra in (["--dry-run"], []):
            report = json.loads(subprocess.check_output([*importer, *extra]))
            skipped = report["skipped"]
            assert "sk-fixture" not in str(report)
            assert report["imported"]["teams"] == 3 and report["imported"]["virtual_keys"] == 5, report
            for name in ("BadCustomer", "BadTeam", "bad-key"):
                assert any(s["name"] == name and "calendar_aligned" in s["reason"] for s in skipped), report
            for label in ("Sales/budgets[1]", "Sales/budgets[2]", "Sales/budgets[3]", "Sales/budgets[4]",
                          "Sales/budgets[5]", "Ops/budget", "Ops/rate_limits", "overflow/rate_limits[11]",
                          "overflow/rate_limits[12]", "Lost", "lost-key"):
                assert any(s["name"] == label for s in skipped), (label, report)
            assert {s["name"] for s in skipped if "eight" in s["reason"]} == {
                "overflow/rate_limits[8]", "overflow/rate_limits[9]", "overflow/budgets[0]"}, report
            assert not any(s["name"] == "catalog" for s in skipped), report
        with start_gateway(binary, ["--config", str(config)]) as (port, _):
            creds = {"email": "operator@local.example", "password": "limits-password"}
            assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
            token = http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
            admin = {"Authorization": "Bearer " + token}
            teams = {t["name"]: t for t in http_json(port, "GET", "/api/teams", headers=admin)[2]["teams"]}
            assert {r["calendar"] for r in teams["customer:Corp"]["limits"]} == {"day", "month"}
            sales, = teams["Sales"]["limits"]
            assert (sales["window_seconds"], sales["max_cost_microusd"], sales["max_requests"]) == (7200, 200, 8)
            keys = {k["name"]: k for k in http_json(port, "GET", "/api/virtual-keys", headers=admin)[2]["keys"]}
            assert keys["rpm"]["rpm_limit"] == 1 and keys["rpm"]["limits"][0]["max_tokens"] == 60
            overflow = keys["overflow"]["limits"]
            assert len(overflow) == 8 and overflow[0]["max_requests"] == 2 and overflow[0]["max_cost_microusd"] == 600
            assert overflow[1]["max_requests"] == 3

            def chat(name, expected, error=None):
                code, _, data = http_json(port, "POST", "/v1/chat/completions", {"model": "chat", "messages": []},
                                           {"Authorization": "Bearer sk-fixture-" + name})
                assert code == expected, (name, code, data)
                if error:
                    assert data["error"]["type"] == error, data

            chat("bad-key", 401)
            chat("lost-key", 401)
            chat("single", 200)
            chat("single", 429, "window_cost_exceeded")
            chat("rpm", 200)
            chat("rpm", 429, "rpm_exceeded")
            chat("other", 429, "window_cost_exceeded")
            chat("ops", 200)
            chat("ops", 429, "window_cost_exceeded")
        up.shutdown()
        print(f"PASS {driver} nested policies, strictest caps, malformed inputs and overflow reports")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True, type=Path)
    binary = parser.parse_args().binary.resolve()
    for storage in ("file", "sqlite"):
        check(binary, storage)
        check_nested(binary, storage)
