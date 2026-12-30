"""Large SQLite comparison with complete hourly rollups and a partial first hour."""
import contextlib
import sqlite3
import sys
import tempfile
import time
from pathlib import Path
import integration_test as it


def check(binary):
    it.TIMEOUT = 45
    with tempfile.TemporaryDirectory() as td:
        args = ["--upstream", "127.0.0.1:1", "--models", "chat", "--state", td]
        creds = {"email": "operator@example.test", "password": "test-account-analytics"}
        with it.start_gateway(binary, args) as (port, _):
            assert it.http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
        now = int(time.time())
        with contextlib.closing(sqlite3.connect(Path(td) / "bloodfrost.db")) as db:
            db.execute("""
                WITH RECURSIVE seq(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM seq WHERE id < 1000000)
                INSERT INTO request_logs (id, team_id, key_id, timestamp, status, model, outcome, total_tokens)
                SELECT id, 3, 5, ? - 86400 - id % 432000, 200, 'chat', 'ok', 10 FROM seq
            """, (now,))
            for i, age in enumerate([700000, 604830, 604700, 60], 1000001):
                db.execute("""
                    INSERT INTO request_logs (id, team_id, key_id, timestamp, status, model, outcome, total_tokens)
                    VALUES (?, 3, 5, ?, 200, 'chat', 'ok', 10)
                """, (i, now - age))
            db.execute("""
                INSERT INTO analytics_rollups
                (hour_ts, team_id, key_id, model, upstream, provider, outcome, cache_status, requests, total_tokens)
                SELECT timestamp/3600*3600, team_id, key_id, model, upstream, provider, outcome, cache_status,
                       count(*),sum(total_tokens) FROM request_logs GROUP BY 1,2,3
            """)
            db.execute("UPDATE storage_meta SET value_i64=1000004 WHERE key IN ('next_log_id','last_rollup_log_id')")
            db.commit()
        with it.start_gateway(binary, args) as (port, _):
            token = it.http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
            start = time.monotonic()
            code, _, data = it.http_json(port, "GET", "/api/governance/analytics?window=7d&group_by=team",
                                         headers={"Authorization": "Bearer " + token})
            elapsed = time.monotonic() - start
            assert code == 200 and data["summary"]["requests"] == 1000002, (code, data.get("summary"))
            assert data["summary"]["total_tokens"] == 10000020
            print(f"SQLite, 1,000,002 requests in seven days, {elapsed:.3f}s")
            assert elapsed < 5, "Dashboard read scanned complete rollup hours"


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve())
