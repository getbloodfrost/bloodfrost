"""Virtual key quota reads must work even when inference is exhausted."""
import argparse
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor

from integration_test import http_json, start_gateway
from test_limits import Upstream

QUOTA = "/api/governance/virtual-keys/quota"


def check(binary, driver):
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(("127.0.0.1", 0), Upstream) as up:
        up.waiting = threading.Event()
        up.resume = threading.Event()
        threading.Thread(target=up.serve_forever, daemon=True).start()
        args = ["--upstream", f"127.0.0.1:{up.server_port}", "--models", "test",
                "--storage", driver, "--state", td]
        creds = {"email": "operator@example.test", "password": "quota-password"}
        admin = {}

        def call(method, path, body=None, status=200, headers=None):
            code, hdr, data = http_json(port, method, path, body, admin if headers is None else headers)
            assert code == status, (path, code, status)
            if path == QUOTA and status == 200:
                assert hdr["cache-control"] == "no-store"
                for denied in ("secret_hash", "key_prefix", "owner_user_id", "private-name", "team_id", key["key"]):
                    assert denied not in json.dumps(data)
            return data

        def quota():
            return call("GET", QUOTA, headers=auth)

        with start_gateway(binary, args) as (port, _):
            call("POST", "/api/auth/bootstrap", creds, 201)
            token = call("POST", "/api/auth/login", creds)["token"]
            admin["Authorization"] = "Bearer " + token
            team = call("POST", "/api/teams", {"name": "private-name", "allowed_models": ["test"]}, 201)
            key = call("POST", "/api/virtual-keys", {"team_id": team["id"], "name": "private-name",
                       "rpm_limit": 5, "max_tokens": 500, "max_requests": 1,
                       "limits": [{"window_seconds": 3600, "max_requests": 4}]}, 201)
            auth = {"x-bf-vk": key["key"]}
            initial = quota()
            assert initial["key_id"] == key["id"] and initial["requests"] == 0
            assert initial["max_tokens"] == 500 and initial["rpm_limit"] == 5
            assert initial["limits"][0]["max_requests"] == 4 and initial["limit_usage"][0]["requests"] == 0
            for headers in ({}, admin, {"Cookie": "bf_session=" + key["key"]}, {"x-api-key": "unknown"}):
                call("GET", QUOTA, status=401, headers=headers)
            for name in ("api-key", "x-api-key", "x-goog-api-key"):
                assert call("GET", QUOTA, headers={name: key["key"]}) == initial
            payload = {"model": "test", "messages": [], "max_tokens": 10, "user": "hold"}
            with ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(call, "POST", "/v1/chat/completions", payload, 200, auth)
                try:
                    assert up.waiting.wait(4)
                    in_flight = quota()
                    assert in_flight["reserved_tokens"] >= 10 and in_flight["requests"] == 1
                finally:
                    up.resume.set()
                future.result()
            call("POST", "/v1/chat/completions", payload, 429, auth)
            used = quota()
            assert used["requests"] == used["max_requests"] == used["rpm_used"] == 1
            assert used["rpm_resets_at"] > 0 and used["reserved_tokens"] == 0
            assert used["total_tokens"] == used["limit_usage"][0]["total_tokens"] == 20
            assert used["limit_usage"][0]["next_expiry_at"] > 0
        with start_gateway(binary, args) as (port, _):
            assert quota()["total_tokens"] == 20
            fresh = call("POST", f"/api/virtual-keys/{key['id']}/rotate", {})["key"]
            call("GET", QUOTA, status=401, headers=auth)
            auth = {"Authorization": "Bearer " + fresh}
            assert quota()["requests"] == 1
            call("DELETE", f"/api/virtual-keys/{key['id']}")
            call("GET", QUOTA, status=401, headers=auth)
        print("PASS virtual key quota", driver)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, required=True)
    gateway = parser.parse_args().binary.resolve()
    for storage_driver in ("sqlite", "file"):
        check(gateway, storage_driver)
