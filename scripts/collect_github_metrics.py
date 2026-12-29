#!/usr/bin/env python3
"""Collect daily GitHub repository and release metrics using only the stdlib.

This is an original clean-room implementation released under Apache-2.0.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import pathlib
import sys
import tempfile
import urllib.error
import urllib.request

DEFAULT_REPO = "getbloodfrost/bloodfrost"
API_ROOT = "https://api.github.com"
ARCH_BUCKETS = ("linux-x86_64", "linux-arm64", "macos-arm64")
ASSET_BUCKETS = ARCH_BUCKETS + ("checksums", "other")
USER_AGENT = "bloodfrost-metrics-collector"


def _count(value: object) -> int:
    """Return an API count as an integer, treating missing values as zero."""
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _date_string(value: object) -> str:
    """Normalize a date to the exact YYYY-MM-DD representation used in JSONL."""
    if isinstance(value, datetime.datetime):
        return value.date().isoformat()
    if isinstance(value, datetime.date):
        return value.isoformat()
    text = str(value)
    try:
        parsed = datetime.date.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(f"invalid UTC date {text!r}; expected YYYY-MM-DD") from exc
    if parsed.isoformat() != text:
        raise ValueError(f"invalid UTC date {text!r}; expected YYYY-MM-DD")
    return text


def classify_asset(name: str) -> str:
    """Classify a release asset into one of the five metrics buckets."""
    lowered = name.lower()
    if (
        "sha256sums" in lowered
        or "checksum" in lowered
        or lowered.endswith(".sha256")
        or lowered.endswith(".sha256sum")
    ):
        return "checksums"
    for bucket in ARCH_BUCKETS:
        if bucket in lowered:
            return bucket
    return "other"


def _published_release(release: object) -> bool:
    if not isinstance(release, dict) or release.get("draft"):
        return False
    # The API normally omits drafts. Keep minimal test/input objects usable while
    # explicitly excluding an object that says it has no publication timestamp.
    return "published_at" not in release or release.get("published_at") is not None


def _traffic_dict(value: object) -> dict | None:
    # An empty object is the fallback shape used by some callers for a 403.
    return value if isinstance(value, dict) and value else None


def build_snapshot(
    repo_meta: dict,
    releases: list,
    clones: dict | None,
    views: dict | None,
    referrers: list | None,
    date_str: str,
) -> dict:
    """Build a JSON-serializable daily snapshot from GitHub API responses.

    Binary downloads are the three platform archive buckets. Checksum and other
    assets are retained in each release's ``assets`` mapping and in the overall
    ``total_asset_downloads`` total, but are not counted as platform binaries.
    """
    repo_meta = repo_meta or {}
    arch_totals = {bucket: 0 for bucket in ARCH_BUCKETS}
    release_rows = []
    total_binary_downloads = 0
    total_asset_downloads = 0

    for release in releases or []:
        if not _published_release(release):
            continue
        assets = {bucket: 0 for bucket in ASSET_BUCKETS}
        binary_downloads = 0
        checksum_downloads = 0
        for asset in release.get("assets") or []:
            if not isinstance(asset, dict):
                continue
            download_count = _count(asset.get("download_count"))
            bucket = classify_asset(str(asset.get("name") or ""))
            assets[bucket] += download_count
            total_asset_downloads += download_count
            if bucket in ARCH_BUCKETS:
                arch_totals[bucket] += download_count
                binary_downloads += download_count
            elif bucket == "checksums":
                checksum_downloads += download_count

        release_rows.append(
            {
                "tag": release.get("tag_name") or release.get("tag") or "",
                "prerelease": bool(release.get("prerelease", False)),
                "published_at": release.get("published_at"),
                "binary_downloads": binary_downloads,
                "checksum_downloads": checksum_downloads,
                "assets": assets,
            }
        )
        total_binary_downloads += binary_downloads

    clones_data = _traffic_dict(clones)
    views_data = _traffic_dict(views)
    referrers_available = referrers is not None
    traffic_available = (
        clones_data is not None and views_data is not None and referrers_available
    )
    traffic = {
        "clones_14d": _count(clones_data.get("count")) if clones_data else 0,
        "clones_14d_uniques": _count(clones_data.get("uniques")) if clones_data else 0,
        "views_14d": _count(views_data.get("count")) if views_data else 0,
        "views_14d_uniques": _count(views_data.get("uniques")) if views_data else 0,
        "clones_daily": list(clones_data.get("clones") or []) if clones_data else [],
        "views_daily": list(views_data.get("views") or []) if views_data else [],
        "referrers": list(referrers) if referrers_available else [],
        "available": traffic_available,
    }

    return {
        "date": _date_string(date_str),
        "repo": repo_meta.get("full_name")
        or repo_meta.get("repo")
        or repo_meta.get("name")
        or "",
        "stars": _count(repo_meta.get("stargazers_count", repo_meta.get("stars"))),
        "forks": _count(repo_meta.get("forks_count", repo_meta.get("forks"))),
        "open_issues": _count(repo_meta.get("open_issues_count")),
        "subscribers_count": _count(repo_meta.get("subscribers_count")),
        "releases_count": len(release_rows),
        "total_binary_downloads": total_binary_downloads,
        "total_asset_downloads": total_asset_downloads,
        "downloads_by_arch": arch_totals,
        "releases": release_rows,
        "traffic": traffic,
        "traffic_access": traffic_available,
    }


def _atomic_write_text(path: pathlib.Path, text: str) -> None:
    """Write text through a sibling temporary file and atomically replace path."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_name = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temporary_name = handle.name
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_name, path)
    finally:
        if temporary_name and os.path.exists(temporary_name):
            os.unlink(temporary_name)


def _read_jsonl(path: pathlib.Path) -> list[dict]:
    if not path.exists():
        return []
    snapshots = []
    with path.open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                value = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid JSONL at {path}:{line_number}: {exc}") from exc
            if not isinstance(value, dict) or not value.get("date"):
                raise ValueError(f"JSONL row at {path}:{line_number} has no date")
            snapshots.append(value)
    return snapshots


def upsert_daily_jsonl(path: str | pathlib.Path, snapshot: dict) -> list[dict]:
    """Insert or replace one date in a sorted JSONL file atomically."""
    target = pathlib.Path(path)
    by_date = {row["date"]: row for row in _read_jsonl(target)}
    snapshot_date = _date_string(snapshot.get("date"))
    by_date[snapshot_date] = snapshot
    snapshots = sorted(by_date.values(), key=lambda row: row["date"])
    content = "".join(
        json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
        for row in snapshots
    )
    _atomic_write_text(target, content)
    return snapshots


def _markdown(value: object) -> str:
    return str(value).replace("|", "\\|").replace("\n", " ")


def _row(values: list[object]) -> str:
    return "| " + " | ".join(_markdown(value) for value in values) + " |"


def _daily_by_date(entries: list) -> dict[str, dict]:
    result = {}
    for entry in entries or []:
        if not isinstance(entry, dict):
            continue
        timestamp = entry.get("timestamp") or entry.get("date")
        if timestamp:
            result[str(timestamp)[:10]] = entry
    return result


def _recent_daily_rows(traffic: dict) -> list[tuple[str, dict, dict]]:
    clones = _daily_by_date(traffic.get("clones_daily") or [])
    views = _daily_by_date(traffic.get("views_daily") or [])
    days = sorted(set(clones) | set(views))[-14:]
    return [(day, clones.get(day, {}), views.get(day, {})) for day in days]


def render_markdown_summary(snapshots: list[dict]) -> str:
    """Render the latest snapshot as a self-contained Markdown report."""
    if not snapshots:
        return "# GitHub & Release Metrics\n\n_No snapshots available._\n"

    ordered = sorted(snapshots, key=lambda row: row.get("date", ""))
    latest = ordered[-1]
    traffic = latest.get("traffic") or {}
    lines = [
        "# GitHub & Release Metrics",
        "",
        f"_Latest snapshot: {latest.get('date', '')}_",
        "",
        "## Latest totals",
        "",
        "| Metric | Value |",
        "|---|---:|",
        _row(["Repository", latest.get("repo", "")]),
        _row(["Stars", latest.get("stars", 0)]),
        _row(["Forks", latest.get("forks", 0)]),
        _row(["Open issues", latest.get("open_issues", 0)]),
        _row(["Subscribers", latest.get("subscribers_count", 0)]),
        _row(["Published releases", latest.get("releases_count", 0)]),
        _row(["Binary downloads", latest.get("total_binary_downloads", 0)]),
        _row(["Total asset downloads", latest.get("total_asset_downloads", 0)]),
        _row(["14-day clones", traffic.get("clones_14d", 0)]),
        _row(["14-day clone uniques", traffic.get("clones_14d_uniques", 0)]),
        _row(["14-day views", traffic.get("views_14d", 0)]),
        _row(["14-day view uniques", traffic.get("views_14d_uniques", 0)]),
    ]
    if not traffic.get("available", latest.get("traffic_access", False)):
        lines.extend(
            [
                "",
                "_Traffic data unavailable; the token may lack push/admin scope._",
            ]
        )

    arch = latest.get("downloads_by_arch") or {}
    release_rows = latest.get("releases") or []
    checksum_downloads = sum(
        _count((release.get("assets") or {}).get("checksums"))
        for release in release_rows
        if isinstance(release, dict)
    )
    other_downloads = sum(
        _count((release.get("assets") or {}).get("other"))
        for release in release_rows
        if isinstance(release, dict)
    )
    lines.extend(
        [
            "",
            "## Downloads by platform",
            "",
            "| Asset bucket | Downloads |",
            "|---|---:|",
        ]
    )
    for bucket in ARCH_BUCKETS:
        lines.append(_row([bucket, arch.get(bucket, 0)]))
    lines.extend(
        [
            _row(["checksums", checksum_downloads]),
            _row(["other", other_downloads]),
        ]
    )

    lines.extend(
        [
            "",
            "## Recent 14 days",
            "",
            "| Date | Clones | Clone uniques | Views | View uniques |",
            "|---|---:|---:|---:|---:|",
        ]
    )
    daily_rows = _recent_daily_rows(traffic)
    if daily_rows:
        for day, clone_row, view_row in daily_rows:
            lines.append(
                _row(
                    [
                        day,
                        _count(clone_row.get("count")),
                        _count(clone_row.get("uniques")),
                        _count(view_row.get("count")),
                        _count(view_row.get("uniques")),
                    ]
                )
            )
    else:
        lines.append("_No daily traffic data available._")

    referrer_rows = [
        row for row in (traffic.get("referrers") or []) if isinstance(row, dict)
    ]
    referrer_rows.sort(key=lambda row: _count(row.get("count")), reverse=True)
    lines.extend(
        [
            "",
            "## Top referrers",
            "",
            "| Referrer | Count | Uniques |",
            "|---|---:|---:|",
        ]
    )
    if referrer_rows:
        for referrer in referrer_rows[:5]:
            lines.append(
                _row(
                    [
                        referrer.get("referrer", ""),
                        _count(referrer.get("count")),
                        _count(referrer.get("uniques")),
                    ]
                )
            )
    else:
        lines.append("_No referrer data available._")

    top_releases = sorted(
        (release for release in release_rows if isinstance(release, dict)),
        key=lambda release: (
            -_count(release.get("binary_downloads")),
            str(release.get("tag", "")),
        ),
    )[:5]
    lines.extend(
        [
            "",
            "## Top 5 releases by binary downloads",
            "",
            "| Release | Prerelease | Published | Binary downloads | Checksum downloads |",
            "|---|---|---|---:|---:|",
        ]
    )
    if top_releases:
        for release in top_releases:
            lines.append(
                _row(
                    [
                        release.get("tag", ""),
                        str(bool(release.get("prerelease", False))).lower(),
                        release.get("published_at") or "",
                        _count(release.get("binary_downloads")),
                        _count(release.get("checksum_downloads")),
                    ]
                )
            )
    else:
        lines.append("_No published releases available._")

    return "\n".join(lines) + "\n"


def _request_headers(token: str | None) -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": USER_AGENT,
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _fetch_json_page(
    url: str, token: str | None = None, optional: bool = False
) -> tuple[object, object]:
    request = urllib.request.Request(url, headers=_request_headers(token))
    try:
        response = urllib.request.urlopen(request, timeout=30)
        try:
            raw = response.read()
            headers = getattr(response, "headers", {}) or {}
        finally:
            close = getattr(response, "close", None)
            if close:
                close()
    except urllib.error.HTTPError as exc:
        if optional and exc.code in (403, 404):
            return None, {}
        raise
    return json.loads(raw.decode("utf-8")), headers


def fetch_json(url: str, token: str | None = None, optional: bool = False) -> object:
    """Fetch one GitHub API JSON response, optionally returning None on 403/404."""
    value, _ = _fetch_json_page(url, token=token, optional=optional)
    return value


def _next_link(headers: object) -> str | None:
    if not headers:
        return None
    link = headers.get("Link") or headers.get("link") or ""
    for part in link.split(","):
        sections = part.split(";")
        if not any(section.strip() == 'rel="next"' for section in sections[1:]):
            continue
        target = sections[0].strip()
        if target.startswith("<") and target.endswith(">"):
            return target[1:-1]
    return None


def fetch_releases(repo: str, token: str | None = None) -> list:
    """Fetch all release pages, retaining the requested 100-item page size."""
    url = f"{API_ROOT}/repos/{repo}/releases?per_page=100"
    releases = []
    seen = set()
    while url and url not in seen:
        seen.add(url)
        page, headers = _fetch_json_page(url, token=token)
        if not isinstance(page, list):
            raise ValueError(f"expected a release list from {url}")
        releases.extend(page)
        url = _next_link(headers)
    return releases


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=DEFAULT_REPO, help="GitHub owner/repository")
    parser.add_argument("--out-jsonl", default="metrics/daily.jsonl")
    parser.add_argument("--out-md", default="metrics/README.md")
    parser.add_argument(
        "--dry-run", action="store_true", help="Print the snapshot without writing files"
    )
    parser.add_argument("--date", dest="date_str", help="Override UTC date (YYYY-MM-DD)")
    args = parser.parse_args(argv)

    repo = args.repo.strip().strip("/")
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    date_str = _date_string(args.date_str) if args.date_str else datetime.datetime.now(
        datetime.timezone.utc
    ).date().isoformat()
    try:
        repo_meta = fetch_json(f"{API_ROOT}/repos/{repo}", token=token)
        if not isinstance(repo_meta, dict):
            raise ValueError("repository endpoint did not return an object")
        repo_meta.setdefault("full_name", repo)
        releases = fetch_releases(repo, token=token)
        clones = fetch_json(
            f"{API_ROOT}/repos/{repo}/traffic/clones", token=token, optional=True
        )
        views = fetch_json(
            f"{API_ROOT}/repos/{repo}/traffic/views", token=token, optional=True
        )
        referrers = fetch_json(
            f"{API_ROOT}/repos/{repo}/traffic/popular/referrers",
            token=token,
            optional=True,
        )
        snapshot = build_snapshot(
            repo_meta, releases, clones, views, referrers, date_str
        )
        if args.dry_run:
            print(json.dumps(snapshot, indent=2, sort_keys=True))
            return 0
        snapshots = upsert_daily_jsonl(args.out_jsonl, snapshot)
        _atomic_write_text(
            pathlib.Path(args.out_md), render_markdown_summary(snapshots)
        )
    except (OSError, ValueError, urllib.error.URLError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(f"Wrote {len(snapshots)} snapshot(s) to {args.out_jsonl}")
    print(f"Wrote Markdown summary to {args.out_md}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
