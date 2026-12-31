#!/usr/bin/env python3
"""Exercise the embedded console with Playwright and a Chromium CTAP2 authenticator."""

import argparse
import json
import shutil
import tempfile
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from integration_test import http_json, start_gateway


def test_browser(binary: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="bf-browser-") as directory, start_gateway(
        binary, ["--upstream", "127.0.0.1:1", "--models", "test", "--state", directory, "--storage", "file"]
    ) as (port, _), sync_playwright() as pw:
        creds = {"email": "owner@example.test", "password": "test-password-123"}
        assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        context = browser.new_context()
        base = f"http://localhost:{port}"
        page = context.new_page()
        page.set_default_timeout(7000)
        errors = []
        context.on("weberror", lambda err: errors.append(str(err.error)))
        cdp = context.new_cdp_session(page)
        cdp.send("WebAuthn.enable")
        authenticator = cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
            "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True,
        }})["authenticatorId"]

        def session():
            cookie, = [c for c in context.cookies() if c["name"] == "bf_session"]
            assert cookie["httpOnly"] and cookie["sameSite"] == "Lax" and not cookie["secure"]
            assert "bf_session" not in page.evaluate("document.cookie")
            storage = page.evaluate("JSON.stringify([sessionStorage, localStorage])")
            assert "bf_session" not in storage and cookie["value"] not in storage
            return cookie["value"]

        def account(action):
            page.get_by_role("button", name="Account menu").click()
            page.get_by_text(action, exact=True).click()

        def records():
            return json.loads((Path(directory) / "state.json").read_text())["passkeys"]

        context.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        anonymous = []
        page.on("response", lambda r: anonymous.append((r.url, r.status)))
        page.goto(base + "/")
        expect(page.get_by_role("heading", name="Sign in to Bloodfrost")).to_be_visible()
        assert not any(url.endswith("/api/auth/me") or status == 401 for url, status in anonymous)
        assert not errors, errors
        page.get_by_label("Email", exact=True).fill(creds["email"])
        page.get_by_label("Password", exact=True).fill(creds["password"])
        page.get_by_role("button", name="Sign in", exact=True).click()
        menu = page.get_by_role("button", name="Account menu")
        expect(menu).to_be_visible()
        previous = session()

        other = context.new_page()
        calls = []
        other.on("request", lambda r: calls.append(r.url) if r.url.endswith("/api/auth/me") else None)
        other.add_init_script("""window.flashed = false;
          new MutationObserver(() => {
            if (document.querySelector('input[type=password]')) window.flashed = true;
          }).observe(document, {subtree:true, childList:true});""")
        other.goto(base + "/admin")
        expect(other.get_by_role("button", name="Account menu")).to_be_visible()
        assert len(calls) == 1 and not other.evaluate("window.flashed")
        page.bring_to_front()  # WebAuthn requires the requesting tab to have focus.

        account("Passkeys")
        page.get_by_label("Passkey name").fill("Test authenticator")
        page.get_by_role("button", name="Register a Passkey").click()
        expect(page.get_by_text("Test authenticator", exact=True)).to_be_visible()
        assert records()[0]["last_used_at"] == 0
        page.get_by_label("Passkey name").fill("Duplicate")
        page.get_by_role("button", name="Register a Passkey").click()
        expect(page.get_by_text("This passkey is already registered.")).to_be_visible()
        page.get_by_role("button", name="Rename").click()
        expect(page.get_by_text("This passkey is already registered.")).to_have_count(0)
        expect(page.get_by_label("Passkey name")).to_be_focused()
        page.get_by_label("Passkey name").fill("Laptop")
        page.get_by_role("button", name="Save name").click()
        expect(page.get_by_text("Laptop", exact=True)).to_be_visible()
        page.get_by_role("button", name="Close dialog").click()
        for scoped in (False, True):
            account("Sign out")
            login = page.get_by_role("button", name="Sign in with Passkey")
            expect(login).to_be_visible()
            assert not any(c["name"] == "bf_session" for c in context.cookies())
            expect(other.get_by_role("button", name="Sign in with Passkey")).to_be_visible()
            if scoped:
                page.get_by_label("Email", exact=True).fill(creds["email"])
            if scoped:
                options = context.request.post(base + "/api/auth/passkey/login/options", data={"email": creds["email"]},
                                               headers={"Origin": base})
                assert options.status == 200 and options.json()["allowCredentials"] == []
                cdp.send("WebAuthn.setAutomaticPresenceSimulation", {"authenticatorId": authenticator, "enabled": False})
                login.click()
                expect(login.locator(".animate-spin")).to_have_count(1)
                expect(page.get_by_role("button", name="Sign in", exact=True).locator(".animate-spin")).to_have_count(0)
                cdp.send("WebAuthn.setAutomaticPresenceSimulation", {"authenticatorId": authenticator, "enabled": True})
            else:
                login.click()
            expect(menu).to_be_visible()
            expect(other.get_by_role("button", name="Account menu")).to_be_visible()
            current = session()
            assert current != previous and records()[0]["last_used_at"] > 0
            previous = current
        # A modified client asking for user presence alone cannot bypass server UV checks.
        assert not errors, errors
        account("Sign out")
        cdp.send("WebAuthn.setUserVerified", {"authenticatorId": authenticator, "isUserVerified": False})

        def no_uv(route):
            response = route.fetch()
            options = response.json()
            assert options["userVerification"] == "required"
            route.fulfill(response=response, json=dict(options, userVerification="discouraged"))

        page.route("**/api/auth/passkey/login/options", no_uv)
        with page.expect_response("**/api/auth/passkey/login/verify") as rejected:
            login.click()
        assert rejected.value.status == 400 and rejected.value.json()["error"]["type"] == "user_verification_required"
        assert not context.cookies()
        page.unroute("**/api/auth/passkey/login/options", no_uv)
        cdp.send("WebAuthn.setUserVerified", {"authenticatorId": authenticator, "isUserVerified": True})
        login.click()
        expect(menu).to_be_visible()
        previous = session()
        errors[:] = [err for err in errors if "400" not in err]
        account("Passkeys")
        page.get_by_role("button", name="Delete", exact=True).click()
        page.get_by_role("button", name="Delete passkey", exact=True).click()
        expect(page.get_by_text("No passkeys registered yet.")).to_be_visible()
        assert records() == []
        assert not errors, errors

        page.get_by_role("button", name="Close dialog").click()

        def button(name):
            return page.get_by_role("button", name=name, exact=True)

        def go(name):
            page.get_by_role("navigation").get_by_role("link", name=name, exact=True).click()

        def action(row, name):
            button("Actions for " + row).click()
            page.get_by_role("menuitem", name=name, exact=True).click()

        def confirm(name):
            page.get_by_role("alertdialog").get_by_role("button", name=name, exact=True).click()

        def api(method, path, body=None, status=200):
            result = context.request.fetch(base + path, method=method, data=body,
                                           headers={"Origin": base, "X-Bloodfrost-CSRF": "1"})
            assert result.status == status, (path, result.status, result.text())
            return result.json()

        for prefix in ("/openai", "/anthropic"):
            assert api("GET", prefix + "/v1/models") == api("GET", "/v1/models")
        email = "member@example.test"
        member = api("POST", "/api/users", dict(creds, email=email, role="member"), 201)
        go("Teams")
        button("Create team").click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_label("Team name").fill("Governed")
        dialog.get_by_role("button", name="Add window").click()
        dialog.get_by_label("Duration", exact=True).fill("2")
        dialog.get_by_label("Spend (USD)", exact=True).fill("3.000001")
        dialog.get_by_role("button", name="Add window").click()
        dialog.get_by_label("Unit", exact=True).nth(1).select_option("month")
        dialog.get_by_label("Spend (USD)", exact=True).nth(1).fill("200")
        dialog.get_by_label("Max active keys per member").fill("1")
        dialog.get_by_label("Requests per key").fill("7")
        dialog.get_by_label("Tokens per key").fill("90")
        dialog.get_by_label("RPM per key").fill("3")
        dialog.get_by_role("button", name="Create team").click()
        expect(page.get_by_text("Team created", exact=True)).to_be_visible()
        team = api("GET", "/api/teams")["teams"][0]
        assert team["limits"][0]["max_cost_microusd"] == 3000001
        assert team["limits"][1]["calendar"] == "month"
        assert team["limits"][1]["max_cost_microusd"] == 200000000
        path = f"/api/teams/{team['id']}"
        api("POST", path + "/members", {"user_id": member["id"], "role": "member"}, 201)
        page.keyboard.press("Escape")
        go("Users & Invites")
        for label in ("Promote to Admin", "Demote to Member"):
            action(email, label)
            confirm(label)
            expected = "admin" if label.startswith("Promote") else "member"
            expect(page.get_by_role("row").filter(has_text=email)).to_contain_text(expected.capitalize())
        action(email, "Impersonate")
        confirm("Impersonate")
        banner = page.get_by_text(f"Viewing as {email} · Impersonated by {creds['email']}")
        expect(banner).to_be_visible()
        expect(page.get_by_role("link", name="Users & Invites")).to_have_count(0)
        expect(other.get_by_text(f"Viewing as {email} · Impersonated by {creds['email']}")).to_be_visible()
        page.set_viewport_size({"width": 375, "height": 740})
        expect(banner).to_be_visible()
        expect(button("Exit impersonation")).to_be_in_viewport()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        page.set_viewport_size({"width": 1280, "height": 720})
        menu.click()
        for label in ("Change password", "Passkeys"):
            expect(page.get_by_role("menuitem", name=label)).to_have_count(0)
        page.keyboard.press("Escape")
        for endpoint in ("change-password", "passkey/register/options"):
            assert api("POST", "/api/auth/" + endpoint, {}, 403)["error"]["type"] == "forbidden_during_impersonation"
        go("Virtual Keys")
        button("Create key").click()
        expect(dialog.get_by_text("0 of 1 active keys", exact=False)).to_be_visible()
        dialog.get_by_label("Name", exact=True).fill("Limited")
        dialog.get_by_text("Limits and models").click()
        dialog.get_by_label("Total requests").fill("8")
        expect(dialog.get_by_role("button", name="Create key")).to_be_disabled()
        dialog.get_by_label("Total requests").clear()
        with page.expect_response(lambda res: res.url.endswith("/api/virtual-keys") and res.request.method == "POST") as issued:
            dialog.get_by_role("button", name="Create key").click()
        expect(page.get_by_text("Copy key", exact=False).first).to_be_visible()
        key = api("GET", "/api/virtual-keys")["keys"][0]
        assert (key["max_requests"], key["max_tokens"], key["rpm_limit"]) == (7, 90, 3)
        spec = {"name": "another", "team_id": team["id"]}
        assert api("POST", "/api/virtual-keys", spec, 409)["error"]["type"] == "key_limit_reached"
        button("I have stored it").click()
        kh = {"Authorization": "Bearer " + issued.value.json()["key"]}
        for _ in range(501):
            assert http_json(port, "POST", "/v1/chat/completions", {"model": "test"}, kh)[0] == 403
        journal = Path(directory) / "request_logs.jsonl"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and (not journal.exists() or len(journal.read_text().splitlines()) < 501):
            time.sleep(.05)
        assert len(journal.read_text().splitlines()) == 501
        assert not json.loads((Path(directory) / "state.json").read_text())["request_logs"]
        go("Request Logs")
        expect(page.get_by_text("Last 5,000 retained requests")).to_be_visible()
        assert api("GET", "/api/governance/logs?limit=1")["total_retained"] == 501
        button("Exit impersonation").click()
        expect(banner).to_have_count(0)
        assert session() == previous
        assert not any(c["name"] == "bf_admin_session" for c in context.cookies())
        go("Teams")
        action("team Governed", "Delete team Governed")
        confirm("Delete team")
        expect(page.get_by_role("region", name="Notifications").get_by_text("Revoke all active keys before deleting this team.")).to_be_visible()
        api("DELETE", f"/api/virtual-keys/{key['id']}")
        action("team Governed", "Edit team Governed")
        dialog.get_by_label("Allow member key creation").uncheck()
        dialog.get_by_role("button", name="Save team").click()
        expect(page.get_by_text("Team updated", exact=True)).to_be_visible()
        go("Users & Invites")
        action(email, "Impersonate")
        confirm("Impersonate")
        expect(banner).to_be_visible()
        go("Virtual Keys")
        expect(button("Create key")).to_be_disabled()
        assert api("POST", "/api/virtual-keys", spec, 403)["error"]["type"] == "member_key_creation_disabled"
        button("Exit impersonation").click()
        expect(banner).to_have_count(0)
        go("Teams")
        action("team Governed", "Delete team Governed")
        confirm("Delete team")
        expect(page.get_by_text("Team deleted", exact=True)).to_be_visible()
        assert api("GET", "/api/teams")["teams"] == []
        assert not [err for err in errors if "409" not in err], errors

        # A wrong current password is a deliberate 401. It must not end the session.
        account("Change password")
        page.get_by_label("Current password").fill("incorrect")
        page.get_by_label("New password").fill("replacement-password")
        with page.expect_response("**/api/auth/change-password") as response:
            page.get_by_role("button", name="Update password").click()
        assert response.value.status == 401
        expect(page.get_by_text("The current password is incorrect.")).to_be_visible()
        page.get_by_role("button", name="Close dialog").click()
        expect(menu).to_be_visible()
        assert session() == previous

        other.close()
        # The authenticator still holds the deleted passkey, so the server must refuse it.
        account("Sign out")
        page.get_by_role("button", name="Sign in with Passkey").click()
        expect(page.get_by_text("This passkey was not accepted. Try another one or use your password.")).to_be_visible()
        assert not any(c["name"] == "bf_session" for c in context.cookies())
        print(f"Chromium {browser.version} passed anonymous boot, password, cookies, cross-tab sessions, "
              "passkeys, UV rejection, spinner isolation, roles, impersonation, mobile banner, team policy, "
              "key cap, team deletion, model aliases and 501 retained requests")
        context.close()
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    test_browser(parser.parse_args().binary)
