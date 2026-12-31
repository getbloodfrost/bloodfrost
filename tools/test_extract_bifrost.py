import json
import os
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest

from tools.extract_bifrost import _connect_ro, _input_identities, _write_output_safely, extract_bifrost_bundle


def _create_sample_config_db(path: pathlib.Path) -> None:
    conn = sqlite3.connect(path)
    try:
        conn.executescript(
            """
            CREATE TABLE config_providers (
                id TEXT PRIMARY KEY,
                name TEXT,
                network_config_json TEXT,
                custom_provider_config_json TEXT
            );
            CREATE TABLE config_keys (
                id TEXT PRIMARY KEY,
                provider_id TEXT,
                name TEXT,
                value TEXT,
                models_json TEXT,
                is_encrypted INTEGER DEFAULT 0
            );
            CREATE TABLE governance_customers (
                id TEXT PRIMARY KEY,
                name TEXT
            );
            CREATE TABLE governance_budgets (
                id TEXT PRIMARY KEY,
                max_limit REAL,
                reset_duration TEXT
            );
            CREATE TABLE governance_rate_limits (
                id TEXT PRIMARY KEY,
                request_max_limit INTEGER,
                request_reset_duration TEXT,
                token_max_limit INTEGER,
                token_reset_duration TEXT
            );
            CREATE TABLE governance_teams (
                id TEXT PRIMARY KEY,
                name TEXT,
                customer_id TEXT,
                budget_id TEXT
            );
            CREATE TABLE governance_virtual_keys (
                id TEXT PRIMARY KEY,
                name TEXT,
                value TEXT,
                is_active INTEGER,
                team_id TEXT,
                customer_id TEXT,
                budget_id TEXT,
                rate_limit_id TEXT,
                is_encrypted INTEGER DEFAULT 0
            );
            CREATE TABLE governance_virtual_key_provider_configs (
                id TEXT PRIMARY KEY,
                virtual_key_id TEXT,
                provider TEXT,
                allowed_models TEXT
            );
            CREATE TABLE users (
                id TEXT PRIMARY KEY,
                email TEXT,
                password_hash TEXT,
                role TEXT
            );
            CREATE TABLE governance_audit_logs (
                id TEXT PRIMARY KEY,
                actor TEXT,
                action TEXT,
                target TEXT,
                detail TEXT
            );
            """
        )
        conn.execute(
            "INSERT INTO config_providers VALUES (?, ?, ?, ?)",
            ("p1", "local-vllm", json.dumps({"base_url": "http://127.0.0.1:8000/v1"}), ""),
        )
        conn.execute(
            "INSERT INTO config_providers VALUES (?, ?, ?, ?)",
            ("p2", "openai", json.dumps({"base_url": "https://api.openai.com/v1"}), ""),
        )
        conn.execute(
            "INSERT INTO config_keys VALUES (?, ?, ?, ?, ?, ?)",
            ("k1", "p1", "local", "", json.dumps(["llama-3-8b"]), 0),
        )
        conn.execute(
            "INSERT INTO config_keys VALUES (?, ?, ?, ?, ?, ?)",
            ("k2", "p2", "prod", "ciphertext", json.dumps(["gpt-4o"]), 1),
        )
        conn.execute("INSERT INTO governance_customers VALUES (?, ?)", ("c1", "acme"))
        conn.execute("INSERT INTO governance_budgets VALUES (?, ?, ?)", ("b1", 50.0, "1M"))
        conn.execute("INSERT INTO governance_rate_limits VALUES (?, ?, ?, ?, ?)", ("rl1", 60, "1m", 0, ""))
        conn.execute("INSERT INTO governance_teams VALUES (?, ?, ?, ?)", ("t1", "platform", "c1", "b1"))
        conn.execute(
            "INSERT INTO governance_virtual_keys VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("vk1", "dev-key", "sk-bf-sqlite-123", 1, "t1", "", "b1", "rl1", 0),
        )
        conn.execute(
            "INSERT INTO governance_virtual_keys VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("vk2", "enc-key", "cipherblob", 1, "t1", "", "", "", 1),
        )
        conn.execute(
            "INSERT INTO governance_virtual_key_provider_configs VALUES (?, ?, ?, ?)",
            ("pc1", "vk1", "local-vllm", json.dumps(["llama-3-8b"])),
        )
        conn.execute(
            "INSERT INTO users VALUES (?, ?, ?, ?)",
            ("u1", "admin@example.test", "$2a$12$neverexported", "admin"),
        )
        conn.execute(
            "INSERT INTO governance_audit_logs VALUES (?, ?, ?, ?, ?)",
            ("a1", "admin@example.test", "key.create", "dev-key", "initial"),
        )
        conn.commit()
    finally:
        conn.close()


def _create_sample_logs_db(path: pathlib.Path) -> None:
    conn = sqlite3.connect(path)
    try:
        conn.executescript(
            """
            CREATE TABLE logs (
                id TEXT PRIMARY KEY,
                virtual_key_id TEXT,
                virtual_key_name TEXT,
                model TEXT,
                status TEXT,
                token_usage TEXT,
                timestamp TEXT
            );
            """
        )
        for i in range(5):
            conn.execute(
                "INSERT INTO logs VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    f"log-{i}",
                    "vk1",
                    "dev-key",
                    "llama-3-8b",
                    "success",
                    json.dumps({"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}),
                    f"2026-12-27T10:00:0{i}Z",
                ),
            )
        conn.commit()
    finally:
        conn.close()


class ExtractBifrostTests(unittest.TestCase):
    def test_budget_alignment_distinguishes_false_from_inherit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "config.db"
            _create_sample_config_db(path)
            initial = extract_bifrost_bundle(config_db=path)["governance"]["budgets"]
            self.assertNotIn("calendar_aligned", initial[0])
            conn = sqlite3.connect(path)
            try:
                for owner in ("customers", "teams", "virtual_keys"):
                    conn.execute(f"ALTER TABLE governance_{owner} ADD COLUMN calendar_aligned TEXT DEFAULT 'oops'")
                conn.execute("ALTER TABLE governance_budgets ADD COLUMN calendar_aligned INTEGER")
                conn.executemany("INSERT INTO governance_budgets VALUES (?, 1, '1d', ?)",
                                 [("daily", 1), ("rolling", 0), ("bad", "nonsense")])
                conn.commit()
            finally:
                conn.close()
            bundle = extract_bifrost_bundle(config_db=path)
            budgets = {b["id"]: b for b in bundle["governance"]["budgets"]}
            for owner in ("customers", "teams", "virtual_keys"):
                self.assertNotIsInstance(bundle["governance"][owner][0]["calendar_aligned"], bool)
            self.assertIs(budgets["daily"]["calendar_aligned"], True)
            self.assertIs(budgets["rolling"]["calendar_aligned"], False)
            self.assertNotIn("calendar_aligned", budgets["b1"])
            self.assertNotIsInstance(budgets["bad"]["calendar_aligned"], bool)

    def test_extracts_budget_owners_and_provider_limit_references(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "config.db"
            _create_sample_config_db(path)
            fields = ("customer_id", "team_id", "virtual_key_id", "provider_config_id", "model_config_id")
            conn = sqlite3.connect(path)
            try:
                for table in ("customers", "teams", "virtual_keys"):
                    conn.execute(f"ALTER TABLE governance_{table} ADD COLUMN calendar_aligned INTEGER DEFAULT 1")
                conn.execute("ALTER TABLE governance_budgets ADD COLUMN reset_config TEXT")
                conn.execute("UPDATE governance_budgets SET reset_duration='1Q', reset_config=? WHERE id='b1'",
                             (json.dumps({"quarter_start_month": 2}),))
                for field in fields:
                    conn.execute(f"ALTER TABLE governance_budgets ADD COLUMN {field} TEXT")
                    conn.execute(f"INSERT INTO governance_budgets(id,max_limit,reset_duration,{field}) VALUES(?,?,?,?)",
                                 (field, 1.0, "1h", "owner"))
                for table in ("customers", "teams", "virtual_key_provider_configs"):
                    conn.execute(f"ALTER TABLE governance_{table} ADD COLUMN rate_limit_id TEXT")
                    conn.execute(f"UPDATE governance_{table} SET rate_limit_id='rl1'")
                for table in ("model_configs", "provider_configs"):
                    conn.execute(f"CREATE TABLE governance_{table} (id TEXT, rate_limit_id TEXT, budget_id TEXT)")
                    conn.execute(f"INSERT INTO governance_{table} VALUES ('cfg', 'rl1', 'b1')")
                conn.execute("ALTER TABLE config_providers ADD COLUMN rate_limit_id TEXT")
                conn.execute("UPDATE config_providers SET rate_limit_id='rl1'")
                conn.commit()
            finally:
                conn.close()
            bundle = extract_bifrost_bundle(config_db=path)
            gov = bundle["governance"]
            budgets = {b["id"]: b for b in gov["budgets"]}
            for field in fields:
                self.assertEqual(budgets[field][field], "owner")
            for table in ("customers", "teams", "virtual_keys"):
                self.assertIs(gov[table][0]["calendar_aligned"], True)
            self.assertEqual(budgets["b1"]["reset_config"], {"quarter_start_month": 2})
            self.assertEqual(gov["customers"][0]["rate_limit_id"], "rl1")
            self.assertEqual(gov["teams"][0]["rate_limit_id"], "rl1")
            self.assertEqual(gov["virtual_keys"][0]["provider_configs"][0]["rate_limit_id"], "rl1")
            for scope in ("model_configs", "provider_configs"):
                self.assertEqual(gov[scope][0]["rate_limit_id"], "rl1")
                self.assertEqual(gov[scope][0]["budget_id"], "b1")
            self.assertEqual(bundle["providers"]["local-vllm"]["rate_limit_id"], "rl1")

    def test_extracts_sqlite_config_and_logs_without_exporting_password_hashes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            cfg_db = root / "config.db"
            logs_db = root / "logs.db"
            _create_sample_config_db(cfg_db)
            _create_sample_logs_db(logs_db)

            bundle = extract_bifrost_bundle(config_db=cfg_db, logs_db=logs_db, max_logs=3)

            self.assertIn("local-vllm", bundle["providers"])
            self.assertIn("openai", bundle["providers"])
            self.assertEqual(len(bundle["governance"]["teams"]), 1)
            self.assertEqual(len(bundle["governance"]["virtual_keys"]), 2)

            vk1 = bundle["governance"]["virtual_keys"][0]
            self.assertEqual(vk1["value"], "sk-bf-sqlite-123")
            self.assertEqual(vk1["provider_configs"][0]["allowed_models"], ["llama-3-8b"])
            # Cumulative usage covers all 5 logs even though max_logs=3
            self.assertEqual(vk1["usage"], {
                "requests": 5,
                "prompt_tokens": 50,
                "completion_tokens": 25,
                "total_tokens": 75,
            })

            vk2 = bundle["governance"]["virtual_keys"][1]
            self.assertTrue(vk2["value"].startswith("enc:"))

            # Password hash is never included in extracted users
            self.assertEqual(len(bundle["users"]), 1)
            self.assertNotIn("password_hash", bundle["users"][0])
            self.assertNotIn("neverexported", json.dumps(bundle))

            # Logs trimmed to max_logs=3 with an explicit warning
            self.assertEqual(len(bundle["request_logs"]), 3)
            self.assertEqual(bundle["request_logs"][0]["status"], 200)
            self.assertGreater(bundle["request_logs"][0]["timestamp"], 0)
            warning_kinds = {w["kind"] for w in bundle["warnings"]}
            self.assertIn("provider_key", warning_kinds)
            self.assertIn("request_log_extract_limit", warning_kinds)

    def test_merges_config_json_and_preserves_unsupported_sections(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_json = pathlib.Path(tmp) / "config.json"
            cfg_json.write_text(
                json.dumps({
                    "providers": {
                        "local": {
                            "network_config": {"base_url": "http://127.0.0.1:8000"},
                            "keys": [{"name": "local", "value": "", "models": ["alpha"]}],
                        }
                    },
                    "governance": {
                        "virtual_keys": [
                            {"id": "vk1", "name": "dev", "value": "sk-bf-1", "allowed_models": ["alpha"]}
                        ]
                    },
                    "mcp": {"servers": [{"name": "docs"}]},
                }),
                encoding="utf-8",
            )
            bundle = extract_bifrost_bundle(config_json=cfg_json)
            self.assertIn("local", bundle["providers"])
            self.assertEqual(len(bundle["governance"]["virtual_keys"]), 1)
            self.assertIn("mcp", bundle)

    def test_sqlite_uri_preserves_special_characters_and_enforces_read_only(self) -> None:
        filenames = (
            "query?mode=rw.db",
            "fragment#mode=rw.db",
            "percent%20.db",
            "foo?mode=rw#bar%20.db",
        )
        for filename in filenames:
            with self.subTest(filename=filename), tempfile.TemporaryDirectory() as tmp:
                path = pathlib.Path(tmp) / filename
                _create_sample_logs_db(path)

                conn = _connect_ro(path)
                try:
                    count = conn.execute("SELECT COUNT(*) FROM logs").fetchone()[0]
                    self.assertEqual(count, 5)
                    with self.assertRaisesRegex(sqlite3.OperationalError, "readonly"):
                        conn.execute("CREATE TABLE write_attempt (id INTEGER)")
                finally:
                    conn.close()

    def test_out_rejects_aliases_of_input_files(self) -> None:
        script = pathlib.Path(__file__).with_name("extract_bifrost.py").resolve()
        for alias_kind in ("same path", "symlink", "hardlink"):
            with self.subTest(alias_kind=alias_kind), tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                input_path = root / "config.json"
                original = b'{"providers": {"local": {"keys": []}}}\n'
                input_path.write_bytes(original)
                if alias_kind == "same path":
                    out_path = input_path
                elif alias_kind == "symlink":
                    out_path = root / "out.json"
                    out_path.symlink_to(input_path)
                else:
                    out_path = root / "out.json"
                    os.link(input_path, out_path)

                result = subprocess.run(
                    [
                        sys.executable,
                        str(script),
                        "--config-json",
                        str(input_path),
                        "--out",
                        str(out_path),
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                )

                self.assertNotEqual(
                    result.returncode,
                    0,
                    msg=f"stdout:\n{result.stdout}\nstderr:\n{result.stderr}",
                )
                self.assertIn("--out", result.stderr)
                self.assertIn("input", result.stderr)
                self.assertEqual(input_path.read_bytes(), original)

    def test_write_output_safely_rejects_post_check_symlink_swap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            input_path = root / "config.json"
            original = b'{"providers": {"local": {"keys": []}}}\n'
            input_path.write_bytes(original)
            out_path = root / "out.json"
            # Simulate a symlink appearing at --out after initial CLI checks.
            out_path.symlink_to(input_path)
            ids = _input_identities([input_path])
            with self.assertRaisesRegex(ValueError, "--out"):
                _write_output_safely(out_path, '{"ok": true}\n', [input_path], ids)
            self.assertEqual(input_path.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
