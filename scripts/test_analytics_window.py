"""Run with python3 test_analytics_window.py /path/to/compiled/gateway.
Uses the adjacent integration_test.py and a disposable SQLite directory.
"""
import contextlib
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

import integration_test as it

it.TIMEOUT = 35.0


def check(binary, directory):
    args = ["--upstream", "127.0.0.1:1", "--models", "chat", "--state", directory]
    creds = {"email": "operator@example.test", "password": "test-account-analytics"}

    def login(port):
        token = it.http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
        return {"Authorization": f"Bearer {token}"}

    # Create real team and key IDs before seeding request metadata offline.
    ids = []
    with it.start_gateway(binary, args) as (port, _):
        assert it.http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
        headers = login(port)
        for name in ("Quiet", "Busy"):
            body = {"name": name, "allowed_models": ["chat"]}
            team = it.http_json(port, "POST", "/api/teams", body, headers)[2]
            key_body = {"name": name, "team_id": team["id"]}
            key = it.http_json(port, "POST", "/api/virtual-keys", key_body, headers)[2]
            ids.append((team["id"], key["id"]))

    now = int(time.time())
    # Earlier history establishes coverage before both requested windows.
    entries = [(1, *ids[0], now - 90000)]
    entries.extend((i, *ids[0], now - 1200) for i in range(2, 102))
    entries.extend((i, *ids[1], now - 200) for i in range(102, 25102))
    with contextlib.closing(sqlite3.connect(Path(directory) / "bloodfrost.db")) as db:
        db.executemany("""
            INSERT INTO request_logs
                (id, team_id, key_id, timestamp, status, model, outcome, usage_known, total_tokens, prompt_tokens)
                VALUES (?, ?, ?, ?, 200, 'chat', 'ok', 1, 10, 10)
        """, entries)
        db.execute("""
            INSERT INTO analytics_rollups
                (hour_ts, team_id, key_id, model, upstream, provider, outcome, cache_status,
                 requests, total_tokens, prompt_tokens)
            SELECT timestamp/3600*3600, team_id, key_id, model, upstream, provider, outcome,
                   cache_status, count(*), sum(total_tokens), sum(prompt_tokens)
            FROM request_logs GROUP BY 1, 2, 3
        """)
        db.commit()
        print("SQLite 1h rows and tokens by team", db.execute("""
            SELECT team_id, count(*), sum(total_tokens) FROM request_logs
            WHERE timestamp > ? GROUP BY team_id
        """, (now - 3600,)).fetchall())

    team, key = ids[0]
    cases = [
        ("window=1h", 25100),
        ("window=1h&group_by=team", 25100),
        ("window=1h&group_by=key", 25100),
        ("window=1h&team_ids=" + str(team) + "," + str(ids[1][0]), 25100),
        ("window=24h", 25100),
        ("window=24h&status=200", 25100),
        ("window=24h&status=2xx", 25100),
        ("window=24h&outcome=served", 25100),
        ("window=24h&group_by=team", 25100),
        ("window=24h&group_by=key", 25100),
        (f"window=1h&team_id={team}", 100),
        (f"window=1h&key_id={key}", 100),
        (f"window=24h&team_id={team}", 100),
        (f"window=24h&team_id={team}&status=200", 100),
    ]
    failed = []
    with it.start_gateway(binary, args) as (port, _):
        headers = login(port)
        status, _, page = it.http_json(port, "GET", "/api/governance/logs?limit=1&status=2xx", headers=headers)
        print("SQL paginated logs", status, page["total_matched"], page["total_retained"])
        for query, expected in cases:
            path = "/api/governance/analytics?" + query
            status, _, data = it.http_json(port, "GET", path, headers=headers)
            assert status == 200, (query, status)
            summary = data["summary"]
            actual = summary["requests"], summary["total_tokens"]
            print(query, "expected", (expected, 10 * expected), "actual", actual,
                  "partial", data["partial"], "rollup", summary["rollup_backed"])
            if "group_by" in query:
                groups = {row["label"]: row["requests"] for row in data["grouped_series"]}
                assert groups == {"Quiet": 100, "Busy": 25000}, (query, groups)
            assert sum(bucket["requests"] for bucket in data["buckets"]) == expected, query
            if actual != (expected, 10 * expected) or data["partial"]:
                failed.append(query)
    if failed:
        raise SystemExit(f"{len(failed)} incorrect or incomplete results")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as td:
        check(Path(sys.argv[1]).resolve(), td)
