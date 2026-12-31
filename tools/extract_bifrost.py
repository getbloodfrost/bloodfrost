#!/usr/bin/env python3
"""Extract Bifrost SQLite/JSON data into a normalized JSON bundle for `bloodfrost import-bifrost`.

Stdlib-only (Python 3.9+), read-only SQLite access. Never copies password hashes,
and preserves unsupported sections/records so `bloodfrost import-bifrost` can report
every skipped item transparently.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import secrets
import sqlite3
import stat
import sys
from typing import Any


def _connect_ro(path: pathlib.Path) -> sqlite3.Connection:
    resolved = path.resolve()
    conn = sqlite3.connect(resolved.as_uri() + "?mode=ro&immutable=0", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def _tables(conn: sqlite3.Connection) -> set[str]:
    cur = conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
    return {str(row[0]) for row in cur.fetchall()}


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    cur = conn.execute(f'PRAGMA table_info("{table}")')
    return {str(row[1]) for row in cur.fetchall()}


def _rows(conn: sqlite3.Connection, table: str) -> list[dict[str, Any]]:
    cur = conn.execute(f'SELECT * FROM "{table}"')
    return [dict(r) for r in cur.fetchall()]


def _parse_json_maybe(value: Any, default: Any) -> Any:
    if value is None:
        return default
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8", errors="replace")
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return default
        try:
            return json.loads(stripped)
        except json.JSONDecodeError:
            return default
    return default


def _parse_str_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return []
        parsed = _parse_json_maybe(stripped, None)
        if isinstance(parsed, list):
            return [str(item).strip() for item in parsed if str(item).strip()]
        return [part.strip() for part in stripped.split(",") if part.strip()]
    return []


def _as_int(value: Any, default: int = 0) -> int:
    if value is None or isinstance(value, bool):
        return default
    try:
        num = int(value)
        return num if num >= 0 else default
    except (TypeError, ValueError):
        return default


def _as_bool(value: Any, default: bool = True) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value != 0
    if isinstance(value, str):
        low = value.strip().lower()
        if low in {"1", "true", "yes"}:
            return True
        if low in {"0", "false", "no"}:
            return False
    return default


def _calendar_fields(row: dict[str, Any]) -> dict[str, bool | str]:
    # Preserve inheritance for absent flags and allow the importer to report
    # malformed values rather than changing the effective reset schedule.
    value = row.get("calendar_aligned")
    if value is None:
        return {}
    normalized = str(value).strip().lower()
    if normalized in ("true", "1", "false", "0"):
        return {"calendar_aligned": normalized in ("true", "1")}
    return {"calendar_aligned": "invalid"}


def _parse_timestamp(value: Any) -> int:
    if value is None:
        return 0
    if isinstance(value, (int, float)):
        num = int(value)
        if num > 10_000_000_000:
            num = num // 1000
        return max(num, 0)
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return 0
        if raw.isdigit():
            return _parse_timestamp(int(raw))
        normalized = raw.replace("Z", "+00:00")
        try:
            parsed = dt.datetime.fromisoformat(normalized)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=dt.timezone.utc)
            return max(int(parsed.timestamp()), 0)
        except ValueError:
            return 0
    return 0


def _status_code(row: dict[str, Any]) -> int:
    for col in ("status_code", "http_status", "status"):
        val = row.get(col)
        if isinstance(val, int) and val > 0:
            return val
        if isinstance(val, str):
            low = val.strip().lower()
            if low.isdigit():
                return int(low)
            if low in {"success", "ok", "completed"}:
                return 200
            if low in {"error", "failed"}:
                return 500
    return 0


def _first_present(row: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        if key in row and row[key] is not None:
            return row[key]
    return None


def _extract_config_db(
    path: pathlib.Path,
    bundle: dict[str, Any],
) -> None:
    conn = _connect_ro(path)
    try:
        tables = _tables(conn)
        warnings: list[dict[str, str]] = bundle["warnings"]
        providers: dict[str, Any] = bundle["providers"]
        gov: dict[str, Any] = bundle["governance"]

        if "config_providers" in tables:
            provider_by_id: dict[str, str] = {}
            for row in _rows(conn, "config_providers"):
                name = str(_first_present(row, "name", "provider") or "").strip()
                if not name:
                    continue
                pid = str(_first_present(row, "id") or name)
                provider_by_id[pid] = name
                entry = providers.setdefault(name, {"keys": []})
                for field in ("budget_id", "rate_limit_id"):
                    if row.get(field):
                        entry[field] = str(row[field])
                net_cfg = _parse_json_maybe(
                    _first_present(row, "network_config_json", "network_config"),
                    {},
                )
                if isinstance(net_cfg, dict) and net_cfg:
                    entry["network_config"] = net_cfg
                custom_cfg = _parse_json_maybe(
                    _first_present(row, "custom_provider_config_json", "custom_provider_config"),
                    {},
                )
                if isinstance(custom_cfg, dict) and custom_cfg:
                    entry["custom_provider_config"] = custom_cfg

            if "config_keys" in tables:
                for row in _rows(conn, "config_keys"):
                    raw_prov = _first_present(row, "provider", "provider_name", "provider_id")
                    prov_name = provider_by_id.get(str(raw_prov or ""), str(raw_prov or "")).strip()
                    if not prov_name:
                        continue
                    entry = providers.setdefault(prov_name, {"keys": []})
                    key_name = str(_first_present(row, "name", "key_id", "id") or "unnamed")
                    key_val = str(_first_present(row, "value", "api_key") or "")
                    if _as_bool(row.get("is_encrypted"), False):
                        warnings.append({
                            "kind": "provider_key",
                            "name": f"{prov_name}/{key_name}",
                            "reason": "encrypted in Bifrost config.db",
                        })
                        key_val = f"enc:{key_val}" if key_val else "enc:encrypted"
                    models = _parse_str_list(_first_present(row, "models_json", "models"))
                    entry.setdefault("keys", []).append({
                        "name": key_name,
                        "value": key_val,
                        "models": models,
                    })

        if "governance_customers" in tables:
            for row in _rows(conn, "governance_customers"):
                gov["customers"].append({
                    **_calendar_fields(row),
                    "id": str(_first_present(row, "id") or ""),
                    "name": str(_first_present(row, "name") or ""),
                    "budget_id": str(row.get("budget_id") or ""),
                    "rate_limit_id": str(row.get("rate_limit_id") or ""),
                })

        if "governance_budgets" in tables:
            for row in _rows(conn, "governance_budgets"):
                config = _first_present(row, "reset_config", "reset_config_json")
                gov["budgets"].append({
                    **_calendar_fields(row),
                    **({"reset_config": _parse_json_maybe(config, "invalid")} if config else {}),
                    "id": str(_first_present(row, "id") or ""),
                    **{owner: str(row[owner]) for owner in (
                        "team_id", "virtual_key_id", "customer_id", "provider_config_id", "model_config_id"
                    ) if row.get(owner) not in (None, "")},
                    "max_limit": _first_present(row, "max_limit") or 0,
                    "reset_duration": str(_first_present(row, "reset_duration") or ""),
                })

        if "governance_rate_limits" in tables:
            for row in _rows(conn, "governance_rate_limits"):
                gov["rate_limits"].append({
                    "id": str(_first_present(row, "id") or ""),
                    "request_max_limit": _as_int(_first_present(row, "request_max_limit")),
                    "request_reset_duration": str(_first_present(row, "request_reset_duration") or ""),
                    "token_max_limit": _as_int(_first_present(row, "token_max_limit")),
                    "token_reset_duration": str(_first_present(row, "token_reset_duration") or ""),
                })

        if "governance_teams" in tables:
            for row in _rows(conn, "governance_teams"):
                gov["teams"].append({
                    **_calendar_fields(row),
                    "id": str(_first_present(row, "id") or ""),
                    "name": str(_first_present(row, "name") or ""),
                    "customer_id": str(_first_present(row, "customer_id") or ""),
                    "budget_id": str(_first_present(row, "budget_id") or ""),
                    "rate_limit_id": str(row.get("rate_limit_id") or ""),
                    "allowed_models": _parse_str_list(_first_present(row, "allowed_models")),
                })

        # Keep unsupported scoped references so the importer can report each
        # one, even when a supported owner also uses the same rate limit.
        for scope in ("model_configs", "provider_configs"):
            table = f"governance_{scope}"
            if table in tables:
                for row in _rows(conn, table):
                    gov[scope].append({field: str(row[field]) for field in (
                        "id", "budget_id", "rate_limit_id", "provider", "model_name"
                    ) if row.get(field) not in (None, "")})

        vk_provider_configs: dict[str, list[dict[str, Any]]] = {}
        if "governance_virtual_key_provider_configs" in tables:
            for row in _rows(conn, "governance_virtual_key_provider_configs"):
                vk_id = str(_first_present(row, "virtual_key_id") or "")
                vk_provider_configs.setdefault(vk_id, []).append({
                    "id": str(row.get("id") or ""),
                    "budget_id": str(row.get("budget_id") or ""),
                    "provider": str(_first_present(row, "provider") or ""),
                    "rate_limit_id": str(row.get("rate_limit_id") or ""),
                    "allowed_models": _parse_str_list(_first_present(row, "allowed_models")),
                })

        if "governance_virtual_keys" in tables:
            for row in _rows(conn, "governance_virtual_keys"):
                vk_id = str(_first_present(row, "id") or "")
                vk_name = str(_first_present(row, "name") or vk_id)
                vk_val = str(_first_present(row, "value") or "")
                if _as_bool(row.get("is_encrypted"), False):
                    vk_val = f"enc:{vk_val}" if vk_val else "enc:encrypted"
                gov["virtual_keys"].append({
                    **_calendar_fields(row),
                    "id": vk_id,
                    "name": vk_name,
                    "value": vk_val,
                    "is_active": _as_bool(row.get("is_active"), True),
                    "team_id": str(_first_present(row, "team_id") or ""),
                    "customer_id": str(_first_present(row, "customer_id") or ""),
                    "budget_id": str(_first_present(row, "budget_id") or ""),
                    "rate_limit_id": str(_first_present(row, "rate_limit_id") or ""),
                    "allowed_models": _parse_str_list(_first_present(row, "allowed_models")),
                    "provider_configs": vk_provider_configs.pop(vk_id, []) if vk_id else [],
                })

        for orphaned in vk_provider_configs.values():
            gov["provider_configs"].extend(orphaned)

        for user_table in ("users", "auth_users", "governance_users"):
            if user_table in tables:
                for row in _rows(conn, user_table):
                    bundle["users"].append({
                        "id": str(_first_present(row, "id") or ""),
                        "email": str(_first_present(row, "email", "username") or ""),
                        "role": str(_first_present(row, "role") or "member"),
                    })

        for audit_table in ("audit_logs", "governance_audit_logs"):
            if audit_table in tables:
                for row in _rows(conn, audit_table):
                    bundle["audit_logs"].append({
                        "actor": str(_first_present(row, "actor", "user_email", "actor_id") or "bifrost"),
                        "action": str(_first_present(row, "action", "event_type") or ""),
                        "target": str(_first_present(row, "target", "resource_id", "resource") or ""),
                        "detail": str(_first_present(row, "detail", "details", "metadata") or ""),
                    })
    finally:
        conn.close()


def _extract_logs_db(
    path: pathlib.Path,
    bundle: dict[str, Any],
    max_logs: int,
) -> None:
    conn = _connect_ro(path)
    try:
        tables = _tables(conn)
        log_table = None
        for candidate in ("logs", "request_logs", "llm_logs"):
            if candidate in tables:
                log_table = candidate
                break
        if log_table is None:
            bundle["warnings"].append({
                "kind": "logs_db",
                "name": path.name,
                "reason": "no recognized logs table found (expected logs, request_logs, or llm_logs)",
            })
            return

        cols = _columns(conn, log_table)
        order_col = "timestamp" if "timestamp" in cols else ("created_at" if "created_at" in cols else "rowid")
        cur = conn.execute(f'SELECT * FROM "{log_table}" ORDER BY "{order_col}" ASC')

        all_entries: list[dict[str, Any]] = []
        usage_by_vk: dict[str, dict[str, int]] = {}

        for raw_row in cur.fetchall():
            row = dict(raw_row)
            vk_id = str(_first_present(row, "virtual_key_id") or "")
            vk_name = str(_first_present(row, "virtual_key_name") or "")
            model = str(_first_present(row, "model", "model_name", "canonical_model_name") or "")
            status = _status_code(row)

            token_usage = _parse_json_maybe(_first_present(row, "token_usage", "token_usage_json", "usage"), {})
            if not isinstance(token_usage, dict):
                token_usage = {}
            prompt_tokens = _as_int(_first_present(row, "prompt_tokens") or token_usage.get("prompt_tokens"))
            completion_tokens = _as_int(_first_present(row, "completion_tokens") or token_usage.get("completion_tokens"))
            total_tokens = _as_int(_first_present(row, "total_tokens") or token_usage.get("total_tokens"))
            if total_tokens == 0 and (prompt_tokens > 0 or completion_tokens > 0):
                total_tokens = prompt_tokens + completion_tokens
            timestamp = _parse_timestamp(_first_present(row, "timestamp", "created_at"))

            entry = {
                "virtual_key_id": vk_id,
                "virtual_key_name": vk_name,
                "model": model,
                "status": status,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": total_tokens,
                "timestamp": timestamp,
            }
            all_entries.append(entry)

            key_ref = vk_id or vk_name
            if key_ref:
                agg = usage_by_vk.setdefault(
                    key_ref,
                    {"requests": 0, "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
                )
                agg["requests"] += 1
                agg["prompt_tokens"] += prompt_tokens
                agg["completion_tokens"] += completion_tokens
                agg["total_tokens"] += total_tokens

        if max_logs > 0 and len(all_entries) > max_logs:
            omitted = len(all_entries) - max_logs
            all_entries = all_entries[-max_logs:]
            bundle["warnings"].append({
                "kind": "request_log_extract_limit",
                "name": path.name,
                "reason": f"omitted {omitted} older rows during extraction (--max-logs={max_logs}); cumulative per-key usage totals preserved",
            })

        bundle["request_logs"].extend(all_entries)

        for vk in bundle["governance"]["virtual_keys"]:
            agg = usage_by_vk.get(vk.get("id", "")) or usage_by_vk.get(vk.get("name", ""))
            if agg:
                vk["usage"] = agg
    finally:
        conn.close()


def _merge_config_json(path: pathlib.Path, bundle: dict[str, Any]) -> None:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("config.json must contain a top-level JSON object")

    if isinstance(data.get("providers"), dict):
        for name, cfg in data["providers"].items():
            if name not in bundle["providers"]:
                bundle["providers"][name] = cfg

    if isinstance(data.get("governance"), dict):
        src_gov = data["governance"]
        dst_gov = bundle["governance"]
        for field in ("customers", "budgets", "rate_limits", "teams", "virtual_keys", "provider_configs", "model_configs"):
            items = src_gov.get(field)
            if isinstance(items, list):
                existing_ids = {
                    str(item.get("id", ""))
                    for item in dst_gov[field]
                    if isinstance(item, dict) and item.get("id")
                }
                for item in items:
                    if isinstance(item, dict):
                        item_id = str(item.get("id", ""))
                        if item_id and item_id in existing_ids:
                            continue
                        dst_gov[field].append(item)

    for section in ("mcp", "plugins", "guardrails", "cache", "routing_rules", "webhooks", "prompt_repository", "oauth"):
        if section in data and data[section]:
            bundle[section] = data[section]


def extract_bifrost_bundle(
    *,
    config_db: pathlib.Path | None = None,
    logs_db: pathlib.Path | None = None,
    config_json: pathlib.Path | None = None,
    max_logs: int = 5000,
) -> dict[str, Any]:
    bundle: dict[str, Any] = {
        "providers": {},
        "governance": {
            "customers": [],
            "budgets": [],
            "rate_limits": [],
            "teams": [],
            "virtual_keys": [],
            "provider_configs": [],
            "model_configs": [],
        },
        "users": [],
        "request_logs": [],
        "audit_logs": [],
        "warnings": [],
    }
    if config_db is not None:
        _extract_config_db(config_db, bundle)
    if config_json is not None:
        _merge_config_json(config_json, bundle)
    if logs_db is not None:
        _extract_logs_db(logs_db, bundle, max_logs=max_logs)
    return bundle


def _input_identities(input_paths: list[pathlib.Path]) -> set[tuple[int, int]]:
    identities: set[tuple[int, int]] = set()
    for path in input_paths:
        try:
            st = os.stat(path)
            identities.add((st.st_dev, st.st_ino))
        except OSError:
            pass
    return identities


def _write_output_safely(
    out_path: pathlib.Path,
    encoded: str,
    input_paths: list[pathlib.Path],
    input_ids: set[tuple[int, int]],
) -> None:
    resolved_out = out_path.resolve()
    for input_path in input_paths:
        if resolved_out == input_path.resolve():
            raise ValueError("--out must not refer to an input file")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    dir_fd = os.open(out_path.parent, dir_flags)
    try:
        name = out_path.name
        if not name or name in (".", ".."):
            raise ValueError("--out must name a file")
        # Reject symlinks and input aliases right before replacement (using dirfd).
        try:
            st = os.lstat(name, dir_fd=dir_fd)
        except FileNotFoundError:
            st = None
        if st is not None:
            if stat.S_ISLNK(st.st_mode):
                raise ValueError("--out must not be a symlink")
            if (st.st_dev, st.st_ino) in input_ids:
                raise ValueError("--out must not refer to an input file")
        tmp_name = f".{name}.tmp.{os.getpid()}.{secrets.token_hex(8)}"
        tmp_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(tmp_name, tmp_flags, 0o600, dir_fd=dir_fd)
        try:
            payload = encoded.encode("utf-8")
            view = memoryview(payload)
            written = 0
            while written < len(payload):
                written += os.write(fd, view[written:])
            os.fsync(fd)
        except BaseException:
            os.close(fd)
            try:
                os.unlink(tmp_name, dir_fd=dir_fd)
            except OSError:
                pass
            raise
        os.close(fd)
        try:
            try:
                st_now = os.lstat(name, dir_fd=dir_fd)
            except FileNotFoundError:
                st_now = None
            if st_now is not None:
                if stat.S_ISLNK(st_now.st_mode):
                    raise ValueError("--out must not be a symlink")
                if (st_now.st_dev, st_now.st_ino) in input_ids:
                    raise ValueError("--out must not refer to an input file")
            # Atomic rename replaces the directory entry itself without following a symlink.
            os.replace(tmp_name, name, src_dir_fd=dir_fd, dst_dir_fd=dir_fd)
        except BaseException:
            try:
                os.unlink(tmp_name, dir_fd=dir_fd)
            except OSError:
                pass
            raise
    finally:
        os.close(dir_fd)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Extract Bifrost SQLite/JSON state into a JSON bundle for `bloodfrost import-bifrost`."
    )
    parser.add_argument("--config-db", type=pathlib.Path, help="Path to Bifrost SQLite config.db")
    parser.add_argument("--logs-db", type=pathlib.Path, help="Path to Bifrost SQLite logs.db")
    parser.add_argument("--config-json", type=pathlib.Path, help="Path to Bifrost declarative config.json")
    parser.add_argument("--max-logs", type=int, default=5000, help="Maximum recent request logs to include (default: 5000)")
    parser.add_argument("--out", type=pathlib.Path, help="Output JSON path (defaults to stdout)")
    args = parser.parse_args(argv)

    if args.config_db is None and args.logs_db is None and args.config_json is None:
        parser.error("provide at least one of --config-db, --logs-db, or --config-json")

    input_paths = [
        path
        for path in (args.config_db, args.logs_db, args.config_json)
        if path is not None
    ]
    input_ids = _input_identities(input_paths)
    if args.out is not None:
        resolved_out = args.out.resolve()
        out_exists = args.out.exists() or args.out.is_symlink()
        for input_path in input_paths:
            same_file = False
            if out_exists:
                try:
                    same_file = os.path.samefile(args.out, input_path)
                except OSError:
                    pass
            if resolved_out == input_path.resolve() or same_file:
                parser.error("--out must not refer to an input file")
        if args.out.is_symlink():
            parser.error("--out must not be a symlink")

    bundle = extract_bifrost_bundle(
        config_db=args.config_db,
        logs_db=args.logs_db,
        config_json=args.config_json,
        max_logs=args.max_logs,
    )
    encoded = json.dumps(bundle, indent=2) + "\n"
    if args.out is not None:
        try:
            _write_output_safely(args.out, encoded, input_paths, input_ids)
        except ValueError as exc:
            parser.error(str(exc))
    else:
        sys.stdout.write(encoded)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
