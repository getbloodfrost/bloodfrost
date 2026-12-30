"""Verify manual catalog queries and route visibility in the embedded console."""

import argparse
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import re
import shutil
import tempfile
import threading

from integration_test import http_json, start_gateway
from playwright.sync_api import expect, sync_playwright
from test_discovery import Catalog


def verify(binary):
    with ThreadingHTTPServer(("127.0.0.1", 0), Catalog) as server, tempfile.TemporaryDirectory() as td:
        server.requests = []
        server.mode = "normal"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        addr = f"127.0.0.1:{server.server_port}"
        cfg = Path(td) / "config.json"
        cfg.write_text(json.dumps({
            "state_dir": td,
            "upstreams": [{"name": "one", "addr": addr, "credentials": [
                {"api_key_env": "BF_TEST_ALPHA"}, {"api_key_env": "BF_TEST_BETA"}]}, {"name": "two", "addr": addr + "/alt"}],
            "routes": [{"model": "chat", "targets": [
                {"upstream": "one", "model": "vendor/chat", "weight": 3},
                {"upstream": "two", "model": "backup"}],
                "rules": [{"when": {"header": "X-Zone", "equals": "private-value", "stream": False},
                           "targets": [{"upstream": "two", "model": "regional"}]}]}],
        }))
        with start_gateway(binary, ["--config", str(cfg)], {"BF_TEST_ALPHA": "alpha-fixture", "BF_TEST_BETA": "beta-fixture"}) as (port, _), sync_playwright() as pw:
            creds = {"email": "operator@example.test", "password": "team-library-fixture"}
            assert http_json(port, "POST", "/api/auth/bootstrap", creds)[0] == 201
            browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
            page = browser.new_page()
            page.set_default_timeout(6000)
            page.goto(f"http://localhost:{port}/")

            def click(label):
                page.get_by_role("button", name=label, exact=True).click()

            def field(label):
                return page.get_by_label(label, exact=True)

            field("Email").fill(creds["email"])
            field("Password").fill(creds["password"])
            click("Sign in")
            page.get_by_role("navigation").get_by_role("link", name=re.compile("Providers")).first.click()
            expect(page.get_by_text("2 credentials", exact=True)).to_be_visible()
            assert "alpha-fixture" not in page.locator("body").inner_text()
            expect(page.get_by_text("Weight 3", exact=True)).to_be_visible()
            expect(page.get_by_text("Fallback only", exact=True)).to_be_visible()
            page.get_by_text("1 routing rule", exact=False).click()
            expect(page.get_by_text("regional", exact=True)).to_be_visible()
            assert "private-value" not in page.locator("body").inner_text()
            click("Discover models")
            dialog = page.get_by_role("dialog")
            expect(dialog).to_be_visible()
            assert not server.requests
            click("List models")
            expect(dialog.get_by_text("Routed", exact=True)).to_have_count(1)
            expect(dialog.get_by_text("No route", exact=True)).to_have_count(1)
            field("Search model IDs").fill("EMBED")
            expect(dialog.get_by_text("vendor/chat", exact=True)).to_have_count(0)
            expect(dialog.get_by_text("embed", exact=True)).to_be_visible()
            page.set_viewport_size({"width": 375, "height": 700})
            field("Upstream").select_option("two")
            expect(dialog.get_by_text("embed", exact=True)).to_have_count(0)
            server.mode = "denied"
            click("List models")
            expect(dialog.get_by_role("alert")).to_be_visible()
            server.mode = "chunked"
            click("Try again")
            expect(dialog.get_by_text("small-π", exact=True)).to_be_visible()
            expect(dialog.get_by_text("More models", exact=False)).to_be_visible()
            assert dialog.evaluate("node => node.scrollWidth <= node.clientWidth")
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(0)
            assert [path for path, _ in server.requests] == ["/v1/models", "/alt/v1/models", "/alt/v1/models"]
            browser.close()
        server.shutdown()
    print("PASS Chromium discovery, weighted routing, retries and mobile layout")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True, type=Path)
    verify(parser.parse_args().binary.resolve())
