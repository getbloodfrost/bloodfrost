"""Provider credentials are configured by the operator and metered across routes."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import json
from pathlib import Path
import subprocess
import tempfile
import threading

from integration_test import http_json, start_gateway
from test_routing_rules import upstream


def check(binary):
    with tempfile.TemporaryDirectory() as td, upstream("primary") as primary, upstream("backup") as backup:
        path = Path(td) / "routes.json"
        env = {"BF_TEST_POOL_FIRST": "alpha-fixture", "BF_TEST_POOL_SECOND": "beta-fixture"}
        first = {"api_key_env": "BF_TEST_POOL_FIRST", "models": ["one"], "rpm_limit": 3}
        second = {"api_key_env": "BF_TEST_POOL_SECOND", "rpm_limit": 2}
        pool = {"name": "primary", "addr": f"127.0.0.1:{primary.server_port}", "credentials": [first, second]}
        fallback = {"name": "backup", "addr": f"127.0.0.1:{backup.server_port}"}
        routes = [{"model": name, "targets": [{"upstream": "primary", "model": model}]}
                  for name, model in [("chat", "one"), ("other", "two")]]
        routes.append({"model": "fallback", "targets": routes[0]["targets"] + [{"upstream": "backup", "model": "three"}]})

        def validate(provider, valid):
            path.write_text(json.dumps({"upstreams": [provider, fallback], "routes": routes,
                                        "cache_max_entries": 5, "cache_default_enabled": True}))
            proc = subprocess.run([binary, "--validate-config", path], capture_output=True, timeout=5)
            assert (proc.returncode == 0) == valid, (provider, proc.returncode)

        for bad in ([first, first], [first], [dict(second, api_key_env="bad name")], [dict(second, model=["one"])],
                    [dict(second, api_key="fixture")], [dict(second, models=[""])], [dict(second, weight=0)]):
            validate(dict(pool, credentials=bad), False)
        validate(dict(pool, api_key_env="ONE"), False)
        validate(pool, True)
        args = ["--config", str(path)]
        missing = subprocess.run([binary, *args], capture_output=True, env={**env, "BF_TEST_POOL_FIRST": ""}, timeout=4)
        assert missing.returncode and b"beta-fixture" not in missing.stdout + missing.stderr

        def ask(model):
            return http_json(port, "POST", "/v1/chat/completions",
                             {"model": model, "messages": [{"role": "user", "content": "hello"}]},
                             {"Authorization": "Bearer client", "X-Custom": "ignore"})[0]

        def calls():
            return [h.get("Authorization") for _, h, _ in primary.calls]

        with start_gateway(binary, args, env=env) as (port, _):
            published = http_json(port, "GET", "/api/providers")[2]
            for secret in [*env.keys(), *env.values()]:
                assert secret not in json.dumps(published)
            assert published["upstreams"][0]["auth_configured"]
            assert ask("other") == 200 and calls() == ["Bearer beta-fixture"]
            with ThreadPoolExecutor(max_workers=8) as executor:
                statuses = list(executor.map(ask, ["chat"] * 15))
            assert Counter(statuses) == {200: 4, 429: 11}
            assert Counter(calls()) == {"Bearer alpha-fixture": 3, "Bearer beta-fixture": 2}
            assert ask("fallback") == 200 and len(backup.calls) == 1
            assert not backup.calls[0][1].get("Authorization")
            assert all("X-Custom" not in h for _, h, _ in primary.calls)
        primary.calls.clear()
        validate(dict(pool, rpm_limit=6, credentials=[dict(first, rpm_limit=0, weight=2),
                                                      dict(second, rpm_limit=0)]), True)
        with start_gateway(binary, args, env=env) as (port, _):
            assert [ask("chat") for _ in range(7)] == [200] * 6 + [429]
            assert Counter(calls()) == {"Bearer alpha-fixture": 4, "Bearer beta-fixture": 2}
        # Upstream throttling must not strand an eligible sibling or configured backup.
        validate(dict(pool, credentials=[dict(first, rpm_limit=0, weight=3), dict(second, rpm_limit=0)]), True)
        primary.calls.clear()
        primary.status_by_key = {"Bearer alpha-fixture": 429}
        with start_gateway(binary, args, env=env) as (port, _):
            assert ask("chat") == 200 and calls() == ["Bearer alpha-fixture", "Bearer beta-fixture"]
            assert ask("chat") == 200 and calls()[-1] == "Bearer beta-fixture"
            assert len(primary.calls) == 3
            primary.status_by_key["Bearer beta-fixture"] = 429
            assert ask("fallback") == 200 and len(backup.calls) == 2
            assert ask("chat") == 429 and len(primary.calls) == 4
        primary.calls.clear()
        with start_gateway(binary, args, env=env) as (port, _):
            assert ask("chat") == 429
            assert calls() == ["Bearer alpha-fixture", "Bearer beta-fixture"]
        primary.calls.clear()
        primary.status_by_key = {"Bearer alpha-fixture": 401}
        with start_gateway(binary, args, env=env) as (port, _):
            assert ask("fallback") == 401 and len(primary.calls) == 1
            assert len(backup.calls) == 2
        # The provider RPM ceiling includes retries and is checked atomically.
        primary.calls.clear()
        primary.status_by_key = {"Bearer alpha-fixture": 429}
        validate(dict(pool, rpm_limit=1), True)
        with start_gateway(binary, args, env=env) as (port, _):
            assert ask("fallback") == 200 and len(backup.calls) == 3
            assert calls() == ["Bearer alpha-fixture"]
        assert b"primary" in missing.stderr and b"BF_TEST_POOL_FIRST" in missing.stderr
        for variable in (None, "alpha-fixture", "bad token", "two\nlines"):
            local = dict(env)
            if variable is None:
                del local["BF_TEST_POOL_SECOND"]
            else:
                local["BF_TEST_POOL_SECOND"] = variable
            result = subprocess.run([binary, *args], capture_output=True, env=local, timeout=4)
            assert result.returncode and b"primary" in result.stderr and b"BF_TEST_POOL_SECOND" in result.stderr
            assert b"alpha-fixture" not in result.stderr and b"bad token" not in result.stderr
        primary.calls.clear()
        primary.status_by_key = {}
        with start_gateway(binary, args, env={**env, "BF_TEST_POOL_FIRST": "alpha-fixture\r\n"}) as (port, _):
            assert ask("chat") == 200 and calls() == ["Bearer alpha-fixture"]
        # A non-pooled 429 remains the provider's own response.
        primary.status_by_key = {"Bearer alpha-fixture": 429}
        validate({"name": "primary", "addr": pool["addr"], "api_key_env": first["api_key_env"]}, True)
        with start_gateway(binary, args, env=env) as (port, _):
            assert ask("fallback") == 429 and len(backup.calls) == 3
        primary.status_by_key["Bearer beta-fixture"] = 503
        validate(pool, True)
        with start_gateway(binary, args, env=env) as (port, _):
            assert ask("fallback") == 200 and len(backup.calls) == 4

        # No rejected status or body can reach the caller. The first accepted
        # event must arrive while the healthy provider still holds the stream.
        primary.calls.clear()
        primary.status_by_key = {"Bearer alpha-fixture": 429}
        primary.finish_stream = threading.Event()
        routes.append({"model": "stream", "targets": [{"upstream": "primary", "model": "test/stream"}]})
        validate(dict(pool, credentials=[dict(first, models=["test/stream"]), second]), True)
        with start_gateway(binary, args, env=env) as (port, _):
            client = HTTPConnection("127.0.0.1", port, timeout=4)
            try:
                client.request("POST", "/v1/chat/completions", json.dumps({"model": "stream", "stream": True,
                               "messages": []}), {"Content-Type": "application/json"})
                response = client.getresponse()
                assert response.status == 200 and response.getheader("Content-Type") == "text/event-stream"
                event = response.readline()
                assert event.startswith(b"data: ") and json.loads(event[6:])["stream_options"]["include_usage"]
                assert calls() == ["Bearer alpha-fixture", "Bearer beta-fixture"]
                primary.finish_stream.set()
                assert response.read().endswith(b"data: [DONE]\n\n")
            finally:
                primary.finish_stream.set()
                client.close()
        print("PASS provider pools, weights, concurrency, 429 fallback, cooldown, startup diagnostics")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, required=True)
    check(parser.parse_args().binary.resolve())
