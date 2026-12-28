#!/usr/bin/env python3
"""Exercise the embedded console with Playwright and a Chromium CTAP2 authenticator."""

import argparse
import json
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from integration_test import http_json, start_gateway


def test_browser(binary: Path) -> None:
    with tempfile.TemporaryDirectory(prefix="bf-browser-") as directory, start_gateway(
        binary, ["--upstream", "127.0.0.1:1", "--models", "test", "--state", directory]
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
        cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {
            "protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
            "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True,
        }})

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

        page.goto(base + "/admin")
        expect(page.get_by_role("heading", name="Sign in to Bloodfrost")).to_be_visible()
        # A first anonymous /me intentionally returns 401. From here on all requests must succeed.
        context.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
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
            login.click()
            expect(menu).to_be_visible()
            expect(other.get_by_role("button", name="Account menu")).to_be_visible()
            current = session()
            assert current != previous and records()[0]["last_used_at"] > 0
            previous = current
        account("Passkeys")
        page.get_by_role("button", name="Delete", exact=True).click()
        page.get_by_role("button", name="Delete passkey", exact=True).click()
        expect(page.get_by_text("No passkeys registered yet.")).to_be_visible()
        assert records() == []
        assert not errors, errors

        # A wrong current password is a deliberate 401. It must not end the session.
        page.get_by_role("button", name="Close dialog").click()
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
        print(f"Chromium {browser.version} passed password, cookie, new tab, register, duplicate, rename, logout, discoverable and scoped login, delete, password 401, deleted passkey refusal")
        context.close()
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    test_browser(parser.parse_args().binary)
