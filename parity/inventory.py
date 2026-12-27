"""Build a read-only Bifrost contract inventory. No service endpoints are called."""

import argparse
import hashlib
import json
import re
import urllib.request
from collections import Counter
from pathlib import Path

REVISION = "1c061d1482ac5392adba2014a88d07049c4e1938"
DIGEST = "e0402f2a64effb3f5f5e8bd2e30f7c3c2474819b907f88b8f4c078f608a76591"
METHODS = {"get", "head", "post", "put", "patch", "delete", "options", "trace"}
IDENTITY = {
    "Users",
    "Teams",
    "Session",
    "RBAC",
    "Projects",
    "Access Profiles",
    "Virtual Keys",
    "API Keys",
    "Audit Logs",
    "Business Units",
}


def fingerprint(document, operation):
    # Include shared schemas once, including cycles. Never fetch referenced URLs.
    seen = {}
    pending = [operation]
    while pending:
        node = pending.pop()
        if isinstance(node, list):
            pending.extend(node)
        if not isinstance(node, dict):
            continue
        pending.extend(node.values())
        if "$ref" not in node:
            continue
        ref = node["$ref"]
        if not ref.startswith("#/"):
            raise ValueError(f"Only local references supported: {ref}")
        if ref in seen:
            continue
        target = document
        for part in ref[2:].split("/"):
            target = target[part.replace("~1", "/").replace("~0", "~")]
        seen[ref] = target
        pending.append(target)
    return hashlib.sha256(
        json.dumps([operation, seen], sort_keys=True).encode()
    ).hexdigest()


def inventory(document):
    rows = {}
    for path, entry in sorted(document["paths"].items()):
        if "$ref" in entry:
            raise ValueError("Bundle path references before importing")
        for method in sorted(METHODS.intersection(entry)):
            op = entry[method]
            metadata = op.get("x-mint", {}).get("metadata", {})
            key = method.upper() + " " + path
            security = op.get("security", document.get("security", []))
            schemes = document.get("components", {}).get("securitySchemes", {})
            contract = [
                op,
                entry.get("parameters", []),
                security,
                {k: schemes.get(k) for rule in security for k in rule},
            ]
            rows[key] = {
                "id": op.get("operationId", ""),
                "tags": sorted(op.get("tags", [])),
                "edition": "Enterprise"
                if metadata.get("tag") == "Enterprise"
                else "unmarked",
                "deprecated": bool(
                    op.get("deprecated", False)
                    or metadata.get("tag") == "Removing soon"
                ),
                "fingerprint": fingerprint(document, contract),
            }
    return rows


def changes(old, new):
    return {
        "added": sorted(new.keys() - old.keys()),
        "removed": sorted(old.keys() - new.keys()),
        "changed": sorted(k for k in old.keys() & new.keys() if old[k] != new[k]),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spec", type=Path, help="Local copy of the bundled JSON")
    parser.add_argument("--revision", default=REVISION)
    parser.add_argument("--sha256")
    parser.add_argument("--against", type=Path, help="Previous inventory JSON")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if not re.fullmatch("[a-f0-9]{40}", args.revision):
        parser.error("Use a full commit SHA")
    digest = DIGEST if args.revision == REVISION else args.sha256
    if not digest:
        parser.error("Supply --sha256 for a new snapshot")
    url = f"https://raw.githubusercontent.com/maximhq/bifrost/{args.revision}/docs/openapi/openapi.json"
    if args.spec:
        data = args.spec.read_bytes()
    else:
        with urllib.request.urlopen(url, timeout=30) as f:
            data = f.read(32 * 1024 * 1024)
    if hashlib.sha256(data).hexdigest() != digest:
        parser.error("Snapshot checksum mismatch")
    rows = inventory(json.loads(data))
    current = {key: value for key, value in rows.items() if not value["deprecated"]}
    counts = Counter(tag for value in current.values() for tag in value["tags"])
    result = {
        "source": url,
        "sha256": digest,
        "total": len(rows),
        "current": len(current),
        "deprecated": len(rows) - len(current),
        "current_by_tag": dict(sorted(counts.items())),
        "account_review": [
            key for key, v in current.items() if IDENTITY.intersection(v["tags"])
        ],
        "operations": rows,
    }
    if args.against:
        result["delta"] = changes(
            json.loads(args.against.read_bytes())["operations"], rows
        )
    args.out.write_text(json.dumps(result, indent=2) + "\n")
    print(
        f"{len(rows)} operations, {len(current)} current, {len(result['account_review'])} account-related candidates"
    )


if __name__ == "__main__":
    main()
