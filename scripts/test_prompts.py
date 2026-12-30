"""Loopback acceptance checks for versioned team prompts. Requires a gateway binary."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile

from integration_test import http_json, start_gateway

ROOT = "/api/prompt-repo/prompts"


def check(binary: Path, driver: str):
    with tempfile.TemporaryDirectory() as td:
        cfg = Path(td) / "config.json"
        cfg.write_text(json.dumps({
            "storage": {"driver": driver}, "state_dir": td,
            "upstreams": [{"name": "local", "addr": "127.0.0.1:1"}],
            "routes": [{"model": "chat", "targets": [{"upstream": "local", "model": "chat"}]}],
        }))
        args = ["--config", str(cfg)]
        admin = {}
        creds = {"email": "operator@example.test", "password": "prompt-password"}

        def call(method, path, body=None, status=200, headers=None):
            code, response_headers, data = http_json(port, method, path, body, admin if headers is None else headers)
            assert code == status, (path, code, status)
            if path.startswith(ROOT) and code in (200, 201) and method != "DELETE":
                assert response_headers.get("cache-control") == "no-store"
            return data

        def login(credentials):
            return {"Authorization": "Bearer " + call("POST", "/api/auth/login", credentials, headers={})["token"]}

        def team(name):
            return call("POST", "/api/teams", {"name": name, "allowed_models": ["chat"]}, 201)["id"]

        def member(owner, name, role):
            data = dict(creds, email=f"{name}@example.test")
            uid = call("POST", "/api/users", dict(data, role="member"), 201)["id"]
            call("POST", f"/api/teams/{owner}/members", {"user_id": uid, "role": role}, 201)
            return uid, login(data)

        with start_gateway(binary, args) as (port, _):
            call("POST", "/api/auth/bootstrap", creds, 201)
            admin.update(login(creds))
            call("GET", ROOT, status=401, headers={})
            assert call("GET", ROOT) == {"prompts": []}
            a, b = team("north"), team("south")
            _, editor = member(a, "editor", "admin")
            uid, reader = member(a, "reader", "member")
            _, other = member(b, "other", "admin")
            api_key = call("POST", "/api/virtual-keys", {"team_id": b, "name": "inference"}, 201)["key"]
            call("GET", ROOT, status=401, headers={"Authorization": "Bearer " + api_key})
            secret = '  private-input-α\n{{text}} "exact"\n'
            new = {"name": "  Draft prompt  ", "team_id": a, "content": secret}
            call("POST", ROOT, new, 403, reader)
            call("POST", ROOT, new, 403, other)
            cookie = {"Cookie": "bf_session=" + editor["Authorization"].split()[1]}
            call("POST", ROOT, new, 403, dict(cookie, Origin="https://elsewhere.test"))
            same_origin = dict(cookie, Origin=f"http://127.0.0.1:{port}")
            for invalid in [dict(name=" "), dict(name="é" * 65), dict(content=" \n"), dict(content="é" * 32769)]:
                call("POST", ROOT, dict(new, **invalid), 400, editor)
            prompt = call("POST", ROOT, new, 201, same_origin)
            assert prompt["name"] == "Draft prompt" and prompt["team_id"] == a
            assert len(prompt["versions"]) == 1
            first = prompt["versions"][0]
            assert first["content"] == secret and first["version"] == 1 and first["created_at"] > 0
            assert call("POST", ROOT, dict(new, name="draft PROMPT"), 409)["error"]["type"] == "prompt_exists"
            assert call("GET", ROOT, headers=other) == {"prompts": []}
            south = call("POST", ROOT, dict(new, team_id=b, content="other-team-only"), 201)
            assert call("GET", ROOT, headers=reader) == {"prompts": [prompt]}
            assert call("GET", ROOT, headers=other) == {"prompts": [south]}
            path = f"{ROOT}/{prompt['id']}"
            versions = path + "/versions"
            revision = {"base_version": 1, "content": "revision-two"}
            call("POST", versions, revision, 403, reader)
            call("POST", versions, revision, 404, other)
            call("DELETE", path, status=403, headers=cookie)
            call("DELETE", path, status=403, headers=reader)
            call("DELETE", path, status=404, headers=other)
            call("POST", versions, {"content": "missing base"}, 400)
            call("POST", versions, dict(revision, content=""), 400)
            assert call("POST", versions, dict(revision, base_version=2), 409)["error"]["type"] == "version_conflict"
            assert call("DELETE", f"/api/teams/{a}", status=409)["error"]["type"] == "team_has_prompts"

            def write(content):
                return http_json(port, "POST", versions, dict(revision, content=content), editor)

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(write, ("revision-left", "revision-right")))
            assert sorted(r[0] for r in results) == [201, 409]
            stored = next(data for status, _, data in results if status == 201)
            assert stored["versions"][0] == first
            assert [v["version"] for v in stored["versions"]] == [1, 2]
            assert call("GET", ROOT, headers=reader) == {"prompts": [stored]}
            assert call("POST", versions, revision, 409)["error"]["type"] == "version_conflict"

        with start_gateway(binary, args) as (port, _):
            admin.update(login(creds))
            assert call("GET", ROOT, headers=reader) == {"prompts": [stored]}
            assert len(call("GET", ROOT)["prompts"]) == 2
            call("DELETE", f"/api/teams/{a}/members/{uid}")
            assert call("GET", ROOT, headers=reader) == {"prompts": []}
            latest = call("POST", versions, dict(revision, base_version=2), 201)
            assert len(latest["versions"]) == 3 and latest["versions"][:2] == stored["versions"]
            assert call("DELETE", path, headers=editor) == {"ok": True}
            call("DELETE", path, status=404)
            call("DELETE", f"/api/teams/{a}")
            audit = call("GET", "/api/governance/audit-logs")["logs"]
            actions = [item["action"] for item in audit if item["action"].startswith("prompt.")]
            assert actions.count("prompt.create") == 2 and actions.count("prompt.version") == 2
            assert actions.count("prompt.delete") == 1
            metadata = json.dumps(audit)
            for marker in ("Draft prompt", "private-input", "other-team-only", "revision-"):
                assert marker not in metadata
        with start_gateway(binary, args) as (port, _):
            assert call("GET", ROOT) == {"prompts": [south]}
            assert call("GET", ROOT, headers=editor) == {"prompts": []}
            # Reach the cap without replacing early versions or losing the latest.
            south_versions = f"{ROOT}/{south['id']}/versions"
            for base in range(1, 64):
                data = call("POST", south_versions, {"base_version": base, "content": str(base)}, 201)
                assert data["versions"][-1]["version"] == base + 1
            full = call("POST", south_versions, {"base_version": 64, "content": "extra"}, 409)
            assert full["error"]["type"] == "version_limit"
            assert call("GET", ROOT, headers=other) == {"prompts": [data]}
        print(f"PASS prompt library ({driver})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", type=Path, required=True)
    gateway = parser.parse_args().binary.resolve()
    for storage_driver in ("sqlite", "file"):
        check(gateway, storage_driver)
