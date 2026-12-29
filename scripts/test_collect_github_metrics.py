#!/usr/bin/env python3
"""Unit tests for scripts/collect_github_metrics.py."""

from __future__ import annotations

import pathlib
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import collect_github_metrics as metrics  # noqa: E402


class BuildSnapshotTest(unittest.TestCase):
    def repo_meta(self) -> dict:
        return {
            "full_name": "getbloodfrost/bloodfrost",
            "stargazers_count": 123,
            "forks_count": 45,
            "open_issues_count": 6,
            "subscribers_count": 78,
        }

    def test_arch_classification_and_asset_totals(self) -> None:
        releases = [
            {
                "tag_name": "v1.0.0",
                "draft": False,
                "prerelease": False,
                "published_at": "2026-01-01T00:00:00Z",
                "assets": [
                    {"name": "bloodfrost-1.0.0-linux-x86_64.tar.gz", "download_count": 10},
                    {"name": "bloodfrost-1.0.0-linux-arm64.tar.gz", "download_count": 20},
                    {"name": "bloodfrost-1.0.0-macos-arm64.tar.gz", "download_count": 30},
                    {"name": "SHA256SUMS.txt", "download_count": 5},
                    {"name": "notes.txt", "download_count": 7},
                ],
            }
        ]
        snapshot = metrics.build_snapshot(
            self.repo_meta(), releases, None, None, None, "2026-01-02"
        )

        self.assertEqual(snapshot["date"], "2026-01-02")
        self.assertEqual(snapshot["repo"], "getbloodfrost/bloodfrost")
        self.assertEqual(snapshot["stars"], 123)
        self.assertEqual(snapshot["forks"], 45)
        self.assertEqual(snapshot["open_issues"], 6)
        self.assertEqual(snapshot["subscribers_count"], 78)
        self.assertEqual(snapshot["releases_count"], 1)
        self.assertEqual(
            snapshot["downloads_by_arch"],
            {"linux-x86_64": 10, "linux-arm64": 20, "macos-arm64": 30},
        )
        # Checksums and unrelated files are not platform binary downloads.
        self.assertEqual(snapshot["total_binary_downloads"], 60)
        self.assertEqual(snapshot["total_asset_downloads"], 72)
        release = snapshot["releases"][0]
        self.assertEqual(release["binary_downloads"], 60)
        self.assertEqual(release["checksum_downloads"], 5)
        self.assertEqual(
            release["assets"],
            {
                "linux-x86_64": 10,
                "linux-arm64": 20,
                "macos-arm64": 30,
                "checksums": 5,
                "other": 7,
            },
        )

    def test_draft_and_unpublished_releases_are_filtered(self) -> None:
        releases = [
            {
                "tag_name": "draft",
                "draft": True,
                "published_at": "2026-01-01T00:00:00Z",
                "assets": [{"name": "linux-x86_64.tar.gz", "download_count": 100}],
            },
            {
                "tag_name": "unpublished",
                "draft": False,
                "published_at": None,
                "assets": [{"name": "linux-x86_64.tar.gz", "download_count": 100}],
            },
            {
                "tag_name": "published",
                "draft": False,
                "published_at": "2026-01-02T00:00:00Z",
                "assets": [],
            },
        ]
        snapshot = metrics.build_snapshot(
            self.repo_meta(), releases, None, None, None, "2026-01-03"
        )
        self.assertEqual(snapshot["releases_count"], 1)
        self.assertEqual(snapshot["releases"][0]["tag"], "published")
        self.assertEqual(snapshot["total_binary_downloads"], 0)

    def test_missing_traffic_is_graceful_and_unavailable(self) -> None:
        snapshot = metrics.build_snapshot(
            self.repo_meta(), [], None, None, None, "2026-01-04"
        )
        self.assertFalse(snapshot["traffic_access"])
        self.assertFalse(snapshot["traffic"]["available"])
        self.assertEqual(snapshot["traffic"]["clones_14d"], 0)
        self.assertEqual(snapshot["traffic"]["views_14d"], 0)
        self.assertEqual(snapshot["traffic"]["clones_daily"], [])
        self.assertEqual(snapshot["traffic"]["views_daily"], [])
        self.assertEqual(snapshot["traffic"]["referrers"], [])

    def test_partial_traffic_retains_available_values(self) -> None:
        clones = {
            "count": 12,
            "uniques": 8,
            "clones": [{"timestamp": "2026-01-04T00:00:00Z", "count": 12, "uniques": 8}],
        }
        snapshot = metrics.build_snapshot(
            self.repo_meta(), [], clones, None, [], "2026-01-04"
        )
        self.assertEqual(snapshot["traffic"]["clones_14d"], 12)
        self.assertEqual(snapshot["traffic"]["clones_14d_uniques"], 8)
        self.assertEqual(snapshot["traffic"]["views_14d"], 0)
        self.assertFalse(snapshot["traffic"]["available"])


class JsonlAndMarkdownTest(unittest.TestCase):
    def test_upsert_replaces_dates_sorts_and_is_idempotent(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "nested" / "daily.jsonl"
            metrics.upsert_daily_jsonl(path, {"date": "2026-01-03", "stars": 3})
            metrics.upsert_daily_jsonl(path, {"date": "2026-01-01", "stars": 1})
            metrics.upsert_daily_jsonl(path, {"date": "2026-01-02", "stars": 2})
            result = metrics.upsert_daily_jsonl(
                path, {"date": "2026-01-03", "stars": 30}
            )

            self.assertEqual(
                [row["date"] for row in result],
                ["2026-01-01", "2026-01-02", "2026-01-03"],
            )
            self.assertEqual(result[-1]["stars"], 30)
            self.assertEqual(len(result), 3)
            before = path.read_bytes()
            metrics.upsert_daily_jsonl(path, {"date": "2026-01-03", "stars": 30})
            self.assertEqual(path.read_bytes(), before)

    def test_markdown_contains_latest_tables_and_top_releases(self) -> None:
        releases = []
        for index, downloads in enumerate((10, 60, 20, 50, 30, 40), start=1):
            releases.append(
                {
                    "tag_name": f"release-{index}",
                    "draft": False,
                    "prerelease": index % 2 == 0,
                    "published_at": f"2026-01-{index:02d}T00:00:00Z",
                    "assets": [
                        {
                            "name": f"bloodfrost-linux-x86_64-{index}.tar.gz",
                            "download_count": downloads,
                        },
                        {"name": "SHA256SUMS.txt", "download_count": 1},
                    ],
                }
            )
        clones = {
            "count": 100,
            "uniques": 80,
            "clones": [
                {"timestamp": "2026-01-01T00:00:00Z", "count": 4, "uniques": 3},
                {"timestamp": "2026-01-02T00:00:00Z", "count": 10, "uniques": 8},
            ],
        }
        views = {
            "count": 200,
            "uniques": 150,
            "views": [
                {"timestamp": "2026-01-01T00:00:00Z", "count": 8, "uniques": 6},
                {"timestamp": "2026-01-02T00:00:00Z", "count": 20, "uniques": 15},
            ],
        }
        referrers = [{"referrer": "https://example.com", "count": 9, "uniques": 4}]
        older = metrics.build_snapshot(
            {"full_name": "old/repo", "stargazers_count": 1},
            [],
            None,
            None,
            None,
            "2026-01-01",
        )
        latest = metrics.build_snapshot(
            {
                "full_name": "getbloodfrost/bloodfrost",
                "stargazers_count": 123,
                "forks_count": 45,
                "open_issues_count": 6,
                "subscribers_count": 78,
            },
            releases,
            clones,
            views,
            referrers,
            "2026-01-02",
        )
        markdown = metrics.render_markdown_summary([latest, older])

        self.assertIn("# GitHub & Release Metrics", markdown)
        self.assertIn("## Latest totals", markdown)
        self.assertIn("## Downloads by platform", markdown)
        self.assertIn("## Recent 14 days", markdown)
        self.assertIn("## Top referrers", markdown)
        self.assertIn("## Top 5 releases by binary downloads", markdown)
        self.assertIn("| Repository | getbloodfrost/bloodfrost |", markdown)
        self.assertIn("| Stars | 123 |", markdown)
        self.assertIn("| linux-x86_64 | 210 |", markdown)
        self.assertIn("| checksums | 6 |", markdown)
        self.assertIn("| 2026-01-02 | 10 | 8 | 20 | 15 |", markdown)
        self.assertIn("https://example.com", markdown)
        self.assertLess(markdown.index("| release-2 |"), markdown.index("| release-4 |"))
        self.assertNotIn("| release-1 |", markdown)

    def test_empty_markdown_is_valid(self) -> None:
        self.assertIn("No snapshots available", metrics.render_markdown_summary([]))


if __name__ == "__main__":
    unittest.main()
