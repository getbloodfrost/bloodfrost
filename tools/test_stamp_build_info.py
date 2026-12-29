#!/usr/bin/env python3
"""Unit tests for scripts/stamp_build_info.py."""

from __future__ import annotations

import pathlib
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import stamp_build_info  # noqa: E402


class StampBuildInfoTest(unittest.TestCase):
    def test_stamps_all_build_constants(self) -> None:
        source = (REPO_ROOT / "src" / "build_info.blood").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            target = pathlib.Path(tmp) / "build_info.blood"
            target.write_text(source, encoding="utf-8")

            rc = stamp_build_info.main(
                [
                    "--version",
                    "v0.1.0-alpha.67",
                    "--commit",
                    "242616BDFE271C7A7E606ED9222DD446397AA9A2",
                    "--channel",
                    "alpha",
                    "--file",
                    str(target),
                ]
            )
            self.assertEqual(rc, 0)
            stamped = target.read_text(encoding="utf-8")
            self.assertIn('priv const BUILD_VERSION: str = "0.1.0-alpha.67"', stamped)
            self.assertIn(
                'priv const BUILD_COMMIT: str = "242616bdfe271c7a7e606ed9222dd446397aa9a2"',
                stamped,
            )
            self.assertIn('priv const BUILD_CHANNEL: str = "alpha"', stamped)

    def test_rejects_invalid_version_or_commit(self) -> None:
        with self.assertRaises(ValueError):
            stamp_build_info.validate_inputs("not-semver", "dev", "dev")
        with self.assertRaises(ValueError):
            stamp_build_info.validate_inputs("0.1.0", "bad\"quote", "stable")
        with self.assertRaises(ValueError):
            stamp_build_info.validate_inputs("0.1.0", "abc", "stable")
        with self.assertRaises(ValueError):
            stamp_build_info.validate_inputs("0.1.0", "242616b", "nightly")


if __name__ == "__main__":
    unittest.main()
