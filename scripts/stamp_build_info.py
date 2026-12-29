#!/usr/bin/env python3
"""Stamp build metadata constants into src/build_info.blood at release build time."""

from __future__ import annotations

import argparse
import pathlib
import re
import sys

SEMVER_RE = re.compile(
    r"^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?$"
)
COMMIT_RE = re.compile(r"^(?:dev|[0-9a-f]{7,40})$")
ALLOWED_CHANNELS = ("dev", "alpha", "beta", "prerelease", "stable")
ALLOWED_TARGETS = ("unknown", "linux-x86_64", "linux-arm64", "macos-arm64")


def validate_inputs(version: str, commit: str, channel: str) -> tuple[str, str, str]:
    clean_version = version.strip().removeprefix("v")
    if not SEMVER_RE.fullmatch(clean_version):
        raise ValueError(f"invalid semver version: {version!r}")

    clean_commit = commit.strip().lower()
    if not COMMIT_RE.fullmatch(clean_commit):
        raise ValueError(f"invalid commit SHA (expected 'dev' or 7-40 hex chars): {commit!r}")

    clean_channel = channel.strip().lower()
    if clean_channel not in ALLOWED_CHANNELS:
        raise ValueError(f"invalid channel {channel!r}; expected one of {', '.join(ALLOWED_CHANNELS)}")

    return clean_version, clean_commit, clean_channel


def replace_const(text: str, name: str, value: str) -> str:
    pattern = re.compile(rf'^(priv const {re.escape(name)}: str = )"[^"\n]*"$', re.MULTILINE)
    updated, count = pattern.subn(rf'\1"{value}"', text, count=1)
    if count != 1:
        raise ValueError(f"expected exactly one {name} constant definition in build_info.blood")
    return updated


def stamp_file(
    path: pathlib.Path,
    version: str,
    commit: str,
    channel: str,
    target: str | None = None,
) -> None:
    clean_version, clean_commit, clean_channel = validate_inputs(version, commit, channel)
    original = path.read_text(encoding="utf-8")
    updated = replace_const(original, "BUILD_VERSION", clean_version)
    updated = replace_const(updated, "BUILD_COMMIT", clean_commit)
    updated = replace_const(updated, "BUILD_CHANNEL", clean_channel)
    if target is not None:
        clean_target = target.strip().lower()
        if clean_target not in ALLOWED_TARGETS:
            raise ValueError(f"invalid target {target!r}; expected one of {', '.join(ALLOWED_TARGETS)}")
        updated = replace_const(updated, "BUILD_TARGET", clean_target)
    path.write_text(updated, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True, help="Semver version (e.g. 0.1.0-alpha.67)")
    parser.add_argument("--commit", required=True, help="Commit SHA (7-40 hex chars) or 'dev'")
    parser.add_argument("--channel", required=True, choices=ALLOWED_CHANNELS, help="Release channel")
    parser.add_argument("--target", choices=ALLOWED_TARGETS, default=None, help="Optional release target triple")
    parser.add_argument(
        "--file",
        default="src/build_info.blood",
        help="Path to build_info.blood (default: src/build_info.blood)",
    )
    args = parser.parse_args(argv)
    try:
        stamp_file(pathlib.Path(args.file), args.version, args.commit, args.channel, args.target)
    except (OSError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
