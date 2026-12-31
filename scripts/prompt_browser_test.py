"""Verify saving and reusing a prompt across browser reloads and team switches."""
import argparse
from pathlib import Path
import shutil
import tempfile

from integration_test import http_json, start_gateway
from playwright.sync_api import expect, sync_playwright


def verify(binary):
    with tempfile.TemporaryDirectory() as td, start_gateway(
        binary, ["--upstream", "127.0.0.1:1", "--models", "test", "--state", td, "--zero-log"]
    ) as (port, _), sync_playwright() as pw:
        creds = {"email": "editor@example.test", "password": "team-library-fixture"}
        assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
        token = http_json(port, "POST", "/api/auth/login", creds)[2]["token"]
        admin = {"Authorization": "Bearer " + token}
        ids = []
        for name in ("Billing", "Support"):
            team = http_json(port, "POST", "/api/teams", {"name": name, "allowed_models": ["test"]}, admin)[2]
            key = http_json(port, "POST", "/api/virtual-keys", {"team_id": team["id"], "name": name}, admin)[2]
            ids.append(str(key["id"]))

        browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page()
        page.set_default_timeout(6000)
        sends = []
        page.on("request", lambda r: sends.append(r.url) if "/api/playground/chat" in r.url else None)
        page.goto(f"http://localhost:{port}/")

        def click(label):
            page.get_by_role("button", name=label, exact=True).click()

        def field(label):
            return page.get_by_label(label, exact=True)

        field("Email").fill(creds["email"])
        field("Password").fill(creds["password"])
        click("Sign in")
        page.get_by_role("link", name="Playground", exact=True).first.click()
        field("Virtual key").select_option(ids[0])
        field("Message").fill("Summarize for finance")
        click("Prompt library")
        click("New prompt")
        expect(field("Prompt text")).to_have_value("Summarize for finance")
        field("Prompt name").fill("Weekly review")
        click("Save prompt")
        click("New version")
        field("Prompt text").fill("Summarize with totals")
        click("Save version")
        expect(field("Preview")).to_have_value("Summarize with totals")
        click("New version")
        field("Prompt text").fill("Summarize {{ticket}} for {{team}}")
        click("Save version")
        field("Variable ticket").fill("Order #4")
        field("Variable team").fill("Billing")
        expect(field("Preview")).to_have_value("Summarize Order #4 for Billing")
        field("Version").select_option("2")
        expect(field("Variable ticket")).to_have_count(0)
        click("Deploy version 2")
        page.get_by_role("alertdialog").get_by_role("button", name="Deploy version 2").click()
        expect(page.get_by_text("Version 2 is live", exact=True)).to_be_visible()
        page.reload()
        field("Virtual key").select_option(ids[0])
        click("Prompt library")
        expect(field("Variable team")).to_have_value("")
        field("Version").select_option("1")
        click("Load into message")
        expect(field("Message")).to_have_value("Summarize for finance")
        field("Virtual key").select_option(ids[1])
        expect(field("Message")).to_have_value("")
        click("Prompt library")
        expect(page.get_by_text("No team prompts yet")).to_be_visible()
        page.keyboard.press("Escape")
        field("Virtual key").select_option(ids[0])
        click("Prompt library")
        expect(page.get_by_text("Version 2 is live", exact=True)).to_be_visible()
        click("Stop deployment")
        page.get_by_role("alertdialog").get_by_role("button", name="Stop deployment").click()
        click("Delete prompt")
        page.get_by_role("alertdialog").get_by_role("button", name="Delete prompt").click()
        expect(page.get_by_text("No team prompts yet")).to_be_visible()
        assert not sends
        assert http_json(port, "GET", "/api/prompt-repo/prompts", headers=admin)[2] == {"prompts": []}
        browser.close()
        print("PASS prompt create, revision, reload, load without sending, team switch and deletion")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True, type=Path)
    verify(parser.parse_args().binary.resolve())
