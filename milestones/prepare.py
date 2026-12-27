#!/usr/bin/env python3
"""Prepare pinned Bubblewrap checks and fx-queue plans for Blood Gateway milestones."""

from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

SHARED = (
    "Blood 0.0.21 on Linux. Preserve CLI `proxy UPSTREAM_PORT MODEL_ALIAS` (and `--listen`/`--upstream`/`--models`/`--state` flags "
    "in M5+) and print one ephemeral or bound localhost listener port on stdout. One request per client connection, "
    "close after response. Forward the UTF-8 JSON request body to upstream with sanitized headers "
    "(Host: <upstream>, Content-Type: application/json, Content-Length: <len>, Connection: close — "
    "strip Authorization, X-Internal, X-Custom, and all other client headers), preserving exact body bytes unless a "
    "configured `public_alias=upstream_model` mapping rewrites the top-level `\"model\"` field via `rewrite_model_field`. "
    "Forward upstream response bytes verbatim with incremental streaming, exact HTTP framing, errors, and prompt disconnect cleanup. "
    "Use blood check, blood lint (0 warnings), blood test, and blood build --release -o /tmp/proxy. "
    "No external installs or dependencies. Keep all existing tests. Do not edit files outside your allowed list."
)

REVIEW_SCOPE = (
    "Review scope: verify ONLY the stated requirements for this milestone. "
    "Bounded concurrency of >=16 simultaneous client handlers (such as 16 accept loops) satisfies the concurrency requirement; "
    "do NOT fail review for capping concurrency at 16+. "
    "Stripping client headers (Authorization, X-Internal, X-Custom) to only Host/Content-Length/Content-Type/Connection is "
    "REQUIRED by the trusted forward check; do NOT ask to forward client headers. "
    "TCP protocol rule: while upstream is silent, client graceful close() without SO_LINGER and client shutdown(SHUT_WR) send "
    "the identical TCP FIN packet on the wire; do NOT require distinguishing graceful close() from shutdown(SHUT_WR) on an idle upstream—"
    "only TCP RST (SO_LINGER(1,0) / POLLERR / POLLHUP) or write failure requires prompt cleanup on an idle upstream. "
    "External black-box HTTP checks run outside the sandbox, so do NOT fail review because `blood test` only lists unit tests. "
    "Start your reply with `pass` if the stated milestone requirements are met."
)

M1_BASE = ["build", "route", "forward", "errors", "stream", "disconnect", "repeat", "recovery", "parallel", "length", "chunked"]
M1B_ALL = M1_BASE + ["slow_clients", "exact_length", "idle_rst"]
M2_ALL = M1B_ALL + ["health", "models", "multi_model", "embeddings"]
M3_ALL = M2_ALL + ["accounts_auth", "teams_rbac", "virtual_keys", "audit_persist"]
M4_ALL = M3_ALL + ["usage_budget", "admin_ui"]
M5_ALL = M4_ALL + ["deploy_flags", "key_prefix", "model_rewrite"]
M6_ALL = M5_ALL + ["large_body", "rbac_strict", "argon2_auth", "clean_poll"]
M7_ALL = M6_ALL + ["blood_025_clean"]
M8_ALL = M7_ALL + ["multi_upstream_config", "failover_offline", "failover_503"]
M9_ALL = M8_ALL + ["token_accounting", "rpm_limit", "request_logs"]
M10_ALL = M9_ALL + ["user_lifecycle", "key_rotation", "admin_console_v2"]


def milestone_specs() -> dict[str, dict]:
    return {
        "m1b-hardening": {
            "width": 2,
            "check_seconds": 65,
            "checks": M1B_ALL,
            "jobs": [
                {
                    "id": "server",
                    "depends_on": [],
                    "allowed": ["main.blood"],
                    "checks": M1_BASE + ["slow_clients"],
                    "review": False,
                    "goal": (
                        "Edit main.blood only. Fix concurrency exhaustion under slow clients and handle case-insensitive "
                        "`Content-Length` headers on incoming requests. Currently four accept loops handle clients inline so "
                        "one SSE stream plus three partial-header clients exhaust all workers. Replace with bounded concurrency "
                        "supporting at least 16 simultaneous client handlers (e.g. 16 concurrent accept loops sharing the listener). "
                        "Ensure 1 open SSE stream plus 4 partial-header clients NEVER block a 6th valid chat request. "
                        "Parse incoming `Content-Length:` case-insensitively. Close every accepted fd even on error. "
                        "Keep existing forward and reply signatures. "
                        + SHARED
                    ),
                },
                {
                    "id": "transport",
                    "depends_on": [],
                    "allowed": ["forward.blood"],
                    "checks": M1_BASE + ["exact_length", "idle_rst"],
                    "review": False,
                    "goal": (
                        "Edit forward.blood only. Fix two response-forwarding bugs while preserving streaming and framing:\n"
                        "1) Exact Content-Length framing: when upstream sends headers+body plus trailing extra bytes "
                        "(e.g. Content-Length: 2 followed by `okEXTRA` in ONE recv), forward ONLY through the exact "
                        "Content-Length body byte (never send `EXTRA`), then return promptly so both sockets close.\n"
                        "2) Downstream RST detection while upstream is idle: before blocking in recv_upto(peer), "
                        "poll BOTH peer and client using std.os.Libc.poll (std.os.PollBatch, std.os.POLLIN | std.os.POLLERR | std.os.POLLHUP, "
                        "short timeout e.g. 50ms) inside `provide { std.os.Libc }` (see `/blood/share/skill/std.sig` for "
                        "`std.os.Libc.poll`, `std.os.Fd.borrow`, `std.os.BorrowedFd.raw_fd`, and `std.os.PollFd`). "
                        "When client signals POLLERR, POLLHUP, or POLLIN with 0-byte EOF/reset, return immediately so peer closes "
                        "within 1.5s even if upstream sends nothing. Keep immediate streaming on every recv, chunked framing, "
                        "502 on connect failure, and bounded memory. "
                        + SHARED
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["server", "transport"],
                    "allowed": ["main.blood", "forward.blood"],
                    "checks": M1B_ALL,
                    "review": True,
                    "goal": (
                        "Edit main.blood and forward.blood only if needed. Verify the combined hardened gateway passes all "
                        "14 checks (including slow_clients with >=16 concurrent handlers, exact_length, and idle_rst) and "
                        "accepts case-insensitive incoming Content-Length headers with zero lint warnings. "
                        + SHARED
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m2-openai-api": {
            "width": 2,
            "check_seconds": 65,
            "checks": M2_ALL + ["m2_routing_unit", "m2_endpoints_unit"],
            "jobs": [
                {
                    "id": "routing",
                    "depends_on": [],
                    "allowed": ["route.blood", "public.blood"],
                    "checks": ["build", "route", "m2_routing_unit"],
                    "review": False,
                    "goal": (
                        "Edit route.blood and public.blood only. Extend model routing to support comma-separated model aliases "
                        "(e.g. `alpha/model,beta/model,embed-1`) while keeping exact matching for a single alias so all existing "
                        "3 public tests pass unchanged. Add:\n"
                        "- `pub fn accepts_model(model: str, aliases: str) -> bool`\n"
                        "- `pub fn accepts_path(request_line: str, model: str, aliases: str) -> Option<str>` returning "
                        "`.Some(\"/v1/chat/completions\")` or `.Some(\"/v1/embeddings\")` for exact HTTP/1.1 POST request lines "
                        "with a matching model, and `.None` otherwise.\n"
                        "Keep `pub fn accepts(request_line: str, model: str, alias: str) -> bool` working for existing tests and "
                        "add at least 2 new Blood unit tests in public.blood (so total executed tests >= 5) testing multi-model "
                        "and embeddings routing. "
                        + SHARED
                    ),
                },
                {
                    "id": "endpoints",
                    "depends_on": [],
                    "allowed": ["api.blood"],
                    "checks": ["build", "route", "m2_endpoints_unit"],
                    "review": False,
                    "goal": (
                        "Create api.blood only (namespace mini_proxy). Implement pure HTTP response helpers:\n"
                        "- `pub fn json_response(status: str, body: str) -> str`: HTTP/1.1 <status> with "
                        "`Content-Type: application/json`, exact `Content-Length`, `Connection: close`, and body.\n"
                        "- `pub fn json_error(status: str, kind: str, msg: str) -> str`.\n"
                        "- `pub fn health_response() -> str`: 200 OK JSON `{\"status\":\"ok\"}`.\n"
                        "- `pub fn models_response(aliases: str) -> str`: 200 OK JSON "
                        "`{\"object\":\"list\",\"data\":[{\"id\":\"...\",\"object\":\"model\"},...]}` listing every non-empty "
                        "comma-separated alias in order (JSON-escaped with `std.json.encode`).\n"
                        "Add at least 2 Blood unit tests in api.blood (so total executed tests >= 5) verifying `health_response` "
                        "and `models_response`. "
                        + SHARED
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["routing", "endpoints"],
                    "allowed": ["main.blood", "forward.blood", "route.blood", "api.blood", "public.blood"],
                    "checks": M2_ALL,
                    "review": True,
                    "goal": (
                        "Wire multi-model routing, `GET /health`, `GET /v1/models`, and `POST /v1/embeddings` into main.blood and forward.blood.\n"
                        "IMPORTANT: HTTP requests without a `Content-Length` header (like `GET /health` and `GET /v1/models`) MUST be handled "
                        "immediately as soon as `\\r\\n\\r\\n` arrives (treat body as empty) instead of waiting for Content-Length! "
                        "Match `Content-Length:` case-insensitively when present.\n"
                        "- `GET /health HTTP/1.1` -> reply locally with `health_response()` (never contact upstream).\n"
                        "- `GET /v1/models HTTP/1.1` -> reply locally with `models_response(alias)` (never contact upstream).\n"
                        "- `POST /v1/chat/completions HTTP/1.1` and `POST /v1/embeddings HTTP/1.1` -> check `accepts_path`, forward to upstream "
                        "using the exact matched path (`POST <path> HTTP/1.1`) with sanitized headers and identical framing/streaming/RST cleanup. "
                        "Preserve all 14 M1b checks plus `health`, `models`, `multi_model`, and `embeddings` (18 checks total). "
                        + SHARED
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m3-accounts-rbac": {
            "width": 2,
            "check_seconds": 75,
            "checks": M3_ALL + ["m3_store_unit", "m3_rbac_unit"],
            "jobs": [
                {
                    "id": "store",
                    "depends_on": [],
                    "allowed": ["store.blood"],
                    "checks": ["build", "route", "m3_store_unit"],
                    "review": False,
                    "goal": (
                        "Create store.blood only (namespace mini_proxy). Implement a durable, restart-safe identity, teams, "
                        "virtual-key, and audit-log store persisted as JSON in a state directory (`--state DIR`) using "
                        "`std.sys.Fs.write_durable` (and loading on startup if the state file exists). Use `std.sys.Fs.with_lock` "
                        "on a lock file in `DIR` to serialize concurrent read-modify-write operations safely across accept loops.\n"
                        "Use `@derive(std.Json)` structs:\n"
                        "- `User`: id, email, password_salt, password_hash (salted BLAKE3 via `std.hash.blake3` + `std.enc.hex_32`; NEVER store plaintext passwords!), role (`admin` or `member`).\n"
                        "- `Session`: token (random hex via `std.sys.Random.bytes(24)` + `std.enc.hex_str`), user_id.\n"
                        "- `TeamMember`: user_id, role.\n"
                        "- `Team`: id, name, allowed_models: Vec<str>, members: Vec<TeamMember>.\n"
                        "- `VirtualKey`: id, team_id, name, secret_hash (or salted BLAKE3 hash of key secret), revoked: bool, max_requests: u64 = 0, requests: u64 = 0.\n"
                        "- `AuditEntry`: id, actor, action, target, detail.\n"
                        "- `GatewayState`: users, sessions, teams, keys, audit_logs, next_id: u64.\n"
                        "Add at least 2 Blood unit tests in store.blood (so total executed tests >= 7) verifying password hashing "
                        "does not contain plaintext and JSON encode/decode round-trips cleanly. "
                        + SHARED
                    ),
                },
                {
                    "id": "rbac",
                    "depends_on": [],
                    "allowed": ["rbac.blood"],
                    "checks": ["build", "route", "m3_rbac_unit"],
                    "review": False,
                    "goal": (
                        "Create rbac.blood only (namespace mini_proxy). Implement pure RBAC, model-policy, and Bearer header helpers:\n"
                        "- `pub fn is_admin(role: str) -> bool`\n"
                        "- `pub fn can_manage_team(user_role: str, is_member: bool) -> bool`\n"
                        "- `pub fn team_allows_model(allowed_models: Vec<str>, model: str) -> bool`\n"
                        "- `pub fn extract_bearer(header_block: str) -> Option<str>` (case-insensitive `Authorization: Bearer <token>`)\n"
                        "- `pub fn request_method_and_path(request_line: str) -> Option<(str, str)>` (only HTTP/1.1)\n"
                        "Add at least 2 Blood unit tests in rbac.blood (so total executed tests >= 7) testing admin vs cross-team "
                        "denial, model allowlists, and bearer extraction. "
                        + SHARED
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["store", "rbac"],
                    "allowed": ["main.blood", "forward.blood", "api.blood", "store.blood", "rbac.blood", "auth.blood"],
                    "checks": M3_ALL,
                    "review": True,
                    "goal": (
                        "Wire full persistent Accounts, Auth, Sessions, Teams, RBAC, Virtual Keys, and Audit Logs into the gateway "
                        "(create `auth.blood` for HTTP management handlers and update `main.blood`/`api.blood`/`store.blood`/`rbac.blood` as needed).\n"
                        "CLI: `./proxy UPSTREAM_PORT MODEL_ALIASES [--state DIR]` (parse optional `--state DIR` in `main()` and provide "
                        "`std.sys.Fs` and `std.sys.Random` in `main()`!). When `--state DIR` is OMITTED, preserve exact M1/M2 unauthenticated "
                        "behavior so all 18 prior checks pass unchanged.\n"
                        "When `--state DIR` IS provided, serialize state updates with `std.sys.Fs.with_lock` + `write_durable` so all state "
                        "survives full server restart, and serve:\n"
                        "- `POST /api/auth/bootstrap` (`{\"email\",\"password\"}`) -> 201 creates initial `admin` user; returns 409 if any user already exists.\n"
                        "- `POST /api/auth/login` (`{\"email\",\"password\"}`) -> 200 `{\"token\":\"...\"}` or 401.\n"
                        "- `POST /api/auth/logout` (Bearer session) -> 200 removes session.\n"
                        "- `GET /api/auth/me` (Bearer session) -> 200 `{\"id\",\"email\",\"role\"}` or 401.\n"
                        "- `POST /api/users` (`{\"email\",\"password\",\"role\"}`, admin only -> 403 for members) -> 201 `{\"id\",\"email\",\"role\"}`; `GET /api/users` (admin only).\n"
                        "- `POST /api/teams` (`{\"name\",\"allowed_models\"}`, admin only) -> 201 `{\"id\",\"name\",\"allowed_models\"}`; `GET /api/teams`; "
                        "`POST /api/teams/{id}/members` (`{\"user_id\",\"role\"}`, admin only) -> 200/201.\n"
                        "- `POST /api/virtual-keys` (`{\"team_id\",\"name\"}`, admin or member of `team_id` -> 403 otherwise) -> 201 `{\"id\",\"team_id\",\"name\",\"key\":\"vk_...\"}`.\n"
                        "- `GET /api/virtual-keys` -> 200 `{\"keys\":[{\"id\",\"team_id\",\"name\",\"revoked\"}]}` (admins see all; members see ONLY their own teams' keys!).\n"
                        "- `DELETE /api/virtual-keys/{id}` (no Content-Length!) -> 200 revokes key (admin or member of key's team only; other teams get 403!).\n"
                        "- `GET /api/governance/audit-logs` -> 200 `{\"logs\":[{\"actor\",\"action\",\"target\",\"detail\"}]}` attributing actions (e.g. `user.create`, `team.create`, `key.create`, `key.revoke`) to the actor's email.\n"
                        "- Gateway enforcement when `--state` is set: `POST /v1/chat/completions` and `POST /v1/embeddings` require `Authorization: Bearer <vk>`. "
                        "Missing/invalid/revoked key -> 401. Model not in key's team `allowed_models` -> 403. Valid active key + allowed model -> forward/stream normally! "
                        "NEVER store plaintext passwords on disk. Pass all 22 checks (`M3_ALL`). "
                        + SHARED
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m4-usage-admin": {
            "width": 2,
            "check_seconds": 75,
            "checks": M4_ALL + ["m4_admin_unit"],
            "jobs": [
                {
                    "id": "admin_html",
                    "depends_on": [],
                    "allowed": ["admin_ui.blood"],
                    "checks": ["build", "route", "m4_admin_unit"],
                    "review": False,
                    "goal": (
                        "Create admin_ui.blood only (namespace mini_proxy). Implement `pub fn admin_html_response() -> str` returning "
                        "HTTP/1.1 200 OK with `Content-Type: text/html; charset=utf-8`, exact `Content-Length`, `Connection: close`, "
                        "and a self-contained HTML+JS admin console (`<html>...</html>`) wired to `/api/auth/login`, `/api/teams`, "
                        "`/api/virtual-keys`, `/api/governance/usage`, and `/api/governance/audit-logs` (no external CDN URLs). "
                        "Add at least 2 Blood unit tests in admin_ui.blood (so total executed tests >= 9) verifying status, Content-Type, "
                        "and HTML markers. "
                        + SHARED
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["admin_html"],
                    "allowed": ["main.blood", "forward.blood", "store.blood", "auth.blood", "api.blood", "admin_ui.blood"],
                    "checks": M4_ALL,
                    "review": True,
                    "goal": (
                        "Wire usage accounting, request budgets, and the embedded Admin UI into the gateway:\n"
                        "- Accept optional `max_requests` integer on `POST /api/virtual-keys` (default 0 = unlimited) and persist it.\n"
                        "- On authorized `/v1/chat/completions` or `/v1/embeddings` requests in `--state` mode: if `max_requests > 0 && requests >= max_requests`, "
                        "reject with HTTP `429 Too Many Requests` JSON error before contacting upstream; otherwise increment & persist `requests`.\n"
                        "- Serve `GET /api/governance/usage` -> 200 `{\"usage\":[{\"key_id\",\"team_id\",\"requests\",\"max_requests\"}]}` "
                        "(admins see all; members see only their teams' keys).\n"
                        "- Serve `GET /admin` (and `GET /`) with `admin_html_response()` (`text/html`).\n"
                        "Pass all 24 checks (`M4_ALL`) with zero lint warnings. "
                        + SHARED
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m5-deploy-ready": {
            "width": 2,
            "check_seconds": 75,
            "checks": M5_ALL + ["m5_config_unit"],
            "jobs": [
                {
                    "id": "config",
                    "depends_on": [],
                    "allowed": ["config.blood"],
                    "checks": ["build", "route", "m5_config_unit"],
                    "review": False,
                    "goal": (
                        "Create config.blood only (namespace mini_proxy). Implement pure CLI config & model-mapping helpers:\n"
                        "- `pub struct GatewayConfig { pub listen: str, pub upstream: str, pub models: str, pub state_dir: str }`.\n"
                        "- `pub fn parse_cli(args: Vec<str>) -> Option<GatewayConfig>` supporting BOTH:\n"
                        "  1) Legacy positional CLI: `UPSTREAM_PORT MODEL_ALIASES [--state DIR]` (sets `listen=\"127.0.0.1:0\"`, `upstream=\"127.0.0.1:<port>\"`), AND\n"
                        "  2) Flag CLI in any order: `--listen HOST:PORT` (default `127.0.0.1:0`), `--upstream HOST:PORT` (required if no positional port), "
                        "`--models SPEC` (required if no positional models), optional `--state DIR`.\n"
                        "- Model-mapping helpers for comma-separated specs where each item is either `alias` or `public_alias=upstream_model`:\n"
                        "  - `pub fn public_model_aliases(spec: str) -> str` (returns comma-separated public aliases only, stripping `=upstream`)\n"
                        "  - `pub fn resolve_upstream_model(spec: str, public_alias: str) -> Option<str>` (returns exact upstream model name if configured, else `.None`)\n"
                        "  - `pub fn rewrite_model_field(body: str, public_alias: str, upstream_model: str) -> str`: if `public_alias == upstream_model`, return `body` unchanged; "
                        "otherwise rewrite ONLY the top-level JSON object's `\"model\"` string value to `upstream_model` (using `std.json.Cursor` to iterate top-level fields and "
                        "preserve all other fields' raw JSON slices verbatim so message contents containing the alias string are NEVER altered!).\n"
                        "Add at least 2 Blood unit tests in config.blood (so total executed tests >= 19) verifying flag parsing, model mapping, and top-level-only JSON model rewriting "
                        "(including a test where message content contains the public alias string and stays unchanged!). "
                        + SHARED
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["config"],
                    "allowed": ["main.blood", "forward.blood", "api.blood", "route.blood", "store.blood", "auth.blood", "config.blood"],
                    "checks": M5_ALL,
                    "review": True,
                    "goal": (
                        "Wire M5 deploy-ready features into the gateway while preserving all 24 M1-M4 checks:\n"
                        "1) Use `parse_cli(args)` in `main()` so both legacy `UPSTREAM_PORT MODEL_ALIASES [--state DIR]` AND flag mode "
                        "`--listen HOST:PORT --upstream HOST:PORT --models SPEC [--state DIR]` work. Bind the listener using `std.sys.SocketAddr.parse(cfg.listen)` "
                        "(and print the actual bound port via `std.sys.Net.local_port(listener)` on stdout as before). Connect to upstream using "
                        "`std.sys.SocketAddr.parse(cfg.upstream)` and send `Host: <cfg.upstream>` in the upstream HTTP request header.\n"
                        "2) Support `public_alias=upstream_model` entries in `--models` / `MODEL_ALIASES`: expose ONLY the public aliases on `GET /v1/models`, "
                        "match routing and team `allowed_models` against the public alias (rejecting unexposed raw upstream names), and rewrite ONLY the top-level "
                        "JSON `\"model\"` field via `rewrite_model_field` before forwarding (updating `Content-Length` to the rewritten byte length). "
                        "When an entry has no `=`, forward the exact original request body bytes unchanged.\n"
                        "3) Prefix newly generated virtual key secrets in `POST /api/virtual-keys` with `vk_blood_` (while keeping existing stored keys valid).\n"
                        "Pass all 27 checks (`M5_ALL`) with zero lint warnings. "
                        + SHARED
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m6-security-hardening": {
            "width": 3,
            "check_seconds": 85,
            "checks": M6_ALL + ["m6_store_kdf_unit"],
            "jobs": [
                {
                    "id": "transport_poll",
                    "depends_on": [],
                    "allowed": ["forward.blood", "rbac.blood", "admin_ui.blood"],
                    "checks": ["build", "route", "stream", "disconnect", "exact_length", "idle_rst", "clean_poll"],
                    "review": False,
                    "goal": (
                        "Edit forward.blood, rbac.blood, and admin_ui.blood only (cooperative worker 1 of 3).\n"
                        "1) In forward.blood: remove the per-chunk `peer_ready` helper that opened/closed a new `std.sys.Poll` on every recv. "
                        "Instead, open ONE `std.sys.Poll` per `forward()` connection (inside `provide { std.sys.Poll.Live }`), register `client` and `peer` "
                        "once with `defer std.sys.Poll.close(mut poller) ?? ()`, and reuse that poller across the forwarding loop! "
                        "Preserve exact streaming, framing, exact_length, disconnect, and idle_rst behavior.\n"
                        "2) Remove the leftover dummy `pub fn main()` blocks from rbac.blood and admin_ui.blood (keeping all tests and zero lint warnings). "
                        + SHARED
                    ),
                },
                {
                    "id": "store_kdf",
                    "depends_on": [],
                    "allowed": ["store.blood"],
                    "checks": ["build", "route", "accounts_auth", "m6_store_kdf_unit"],
                    "review": False,
                    "goal": (
                        "Edit store.blood only (cooperative worker 2 of 3).\n"
                        "1) Upgrade user password hashing to Blood stdlib Argon2id: `std.crypto.argon2id(password_bytes, salt_bytes, 16384u32, 2u32, 1u32, 32u64)` "
                        "(note: salt must be >= 8 bytes; pad short salts to >=8 bytes if needed, and production uses `random_hex(16)` = 32 bytes). "
                        "Encode the stored `password_hash` as `\"argon2id$\" + std.enc.hex_str(tag)` so every newly created user hash starts with `argon2id$`. "
                        "Use constant-time comparison (`std.crypto.ct_eq`) when verifying password hashes and virtual key hashes.\n"
                        "2) Add `pub expires_at: u64 = 0` to `Session` (default 0 preserves backward compatibility with existing JSON). "
                        "Enforce session expiration directly inside `read_state_file` (using `provide { std.sys.Clock.Live } { ... }` to get `now_secs = std.sys.Clock.wall().ns.to_u64() / 1000000000u64` "
                        "and filtering `state.sessions` through `session_active(s, now_secs)` so expired sessions are pruned on load AND `session_active`/`now_epoch_secs` are "
                        "reachable from production code with 0 `unwired_export` lint warnings, without changing `load_state`/`transact` signatures!).\n"
                        "Add at least 1 new unit test in store.blood (so total executed tests >= 22) verifying Argon2id prefix + `session_active` expiration. "
                        + SHARED
                    ),
                },
                {
                    "id": "body_limits",
                    "depends_on": [],
                    "allowed": ["main.blood"],
                    "checks": ["build", "route", "parallel", "slow_clients", "deploy_flags", "model_rewrite", "large_body"],
                    "review": False,
                    "goal": (
                        "Edit main.blood only (cooperative worker 3 of 3).\n"
                        "1) Raise the request body limit on `/v1/chat/completions` and `/v1/embeddings` from 64 KiB to **16 MiB** (`16777216` bytes) "
                        "while keeping HTTP headers capped at 64 KiB (`65536` bytes) and management `/api/*` bodies capped at 256 KiB (`262144` bytes). "
                        "If declared `Content-Length` exceeds the applicable cap (e.g. > 16 MiB on `/v1/*`), immediately send `413 Payload Too Large` JSON error and close!\n"
                        "2) In stateful gateway mode (`handle_client_stateful`), reject `/v1/chat/completions` and `/v1/embeddings` with `404 Not Found` "
                        "if the requested `model` is NOT in the gateway's configured `--models` / `MODEL_ALIASES` (even if a team's `allowed_models` lists it!).\n"
                        "3) IMPORTANT: PRESERVE M5's `resolve_upstream_model` and `rewrite_model_field` calls in both stateless and stateful forwarding paths so `model_rewrite` keeps passing! "
                        + SHARED
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["transport_poll", "store_kdf", "body_limits"],
                    "allowed": ["main.blood", "store.blood", "auth.blood", "api.blood", "forward.blood", "config.blood", "rbac.blood", "admin_ui.blood"],
                    "checks": M6_ALL,
                    "review": True,
                    "goal": (
                        "Wire the remaining strict RBAC, session TTL, and cleanup changes into auth.blood (and any integration glue) on top of the "
                        "three cooperative Wave-1 modules (`transport_poll`, `store_kdf`, `body_limits`):\n"
                        "1) Strict RBAC (`rbac_strict`) in auth.blood:\n"
                        "   - `GET /api/teams`: non-admin members MUST see ONLY teams they belong to (admins see all teams).\n"
                        "   - `GET /api/governance/audit-logs`: require `is_admin(actor.role)` (return `403 Forbidden` for non-admin members!).\n"
                        "2) Session TTL (`argon2_auth`) in auth.blood:\n"
                        "   - On `POST /api/auth/login`, set `Session.expires_at = now_epoch_secs() + 86400u64` (24h TTL; add `std.sys.Clock` to needs where required).\n"
                        "   - In `principal()`, reject expired sessions (`!session_active(session, now_secs)`).\n"
                        "3) Remove any leftover `// NEXT` comment in auth.blood.\n"
                        "Pass all 31 checks (`M6_ALL`) with zero lint warnings. "
                        + SHARED
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m7-blood-025-upgrade": {
            "width": 2,
            "check_seconds": 85,
            "toolchain_version": "0.0.25",
            "checks": M7_ALL,
            "jobs": [
                {
                    "id": "integration",
                    "depends_on": [],
                    "allowed": ["package.blood", "main.blood", "forward.blood", "route.blood", "public.blood", "api.blood", "store.blood", "rbac.blood", "auth.blood", "admin_ui.blood", "config.blood"],
                    "checks": M7_ALL,
                    "review": True,
                    "goal": (
                        "Upgrade Blood Gateway cleanly to **Blood 0.0.25** (currently mounted at `/blood/blood` with `0.0.25` skill docs at `/blood/share/skill/`):\n"
                        "1) Run `blood rewrite --to 0.0.25 --from 0.0.21 --apply --allow-dirty` and inspect/apply any needed built-in passes "
                        "(`blood rewrite --pass ... --apply --allow-dirty`) so every rewrite check reports `0 files would change.`.\n"
                        "2) Resolve EVERY `blood 0.0.25` compiler, test, and lint finding down to **0 errors, 0 warnings, AND 0 advice** "
                        "(`blood --json lint` must have `count: 0`, including fixing any `swappable_str_params` advice by grouping related string args into clean named structs!).\n"
                        "3) Verify all unit tests pass (`blood test`), release build succeeds (`blood build --release -o /tmp/proxy`), and ALL 32 checks (`M7_ALL`) pass on Blood 0.0.25.\n"
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m8-multi-upstream": {
            "width": 2,
            "check_seconds": 85,
            "toolchain_version": "0.0.25",
            "checks": M8_ALL + ["m8_providers_unit"],
            "jobs": [
                {
                    "id": "providers_cfg",
                    "depends_on": [],
                    "allowed": ["providers.blood"],
                    "checks": ["build", "route", "m8_providers_unit"],
                    "review": False,
                    "goal": (
                        "Create providers.blood only (namespace mini_proxy) on Blood 0.0.25 (0 lint warnings/errors; avoid unwired_export by keeping pure helpers tested and cleanly structured—remember Blood lint warns on unused pub fns, so mark internal helpers priv or only expose what's needed; wait: if a pub fn isn't called from main() yet during Wave 1, you can mark it pub ONLY once wired OR verify `blood --json lint` has 0 warnings!).\n"
                        "Actually: in Blood 0.0.25, `unwired_export` fires on `pub fn` not reachable from `main()`. To keep 0 lint warnings in Wave 1 before integration wires it, make helper structs `pub` and make functions `priv fn` (inside same `namespace mini_proxy`, so `main.blood` and `auth.blood` can call them directly in Wave 2 without needing `pub`!).\n"
                        "Implement JSON config structs (`@derive(std.Json)`): `UpstreamDef { name: str, addr: str }`, `RouteTarget { upstream: str, model: str }`, "
                        "`ModelRoute { model: str, targets: Vec<RouteTarget> }`, `FileGatewayConfig { listen: str = \"127.0.0.1:0\", state_dir: str = \"\", upstreams: Vec<UpstreamDef>, routes: Vec<ModelRoute> }`.\n"
                        "Implement `priv fn load_gateway_config(path: str) -> FileGatewayConfig`, `priv fn resolve_route_targets(cfg: FileGatewayConfig, public_model: str) -> Vec<(str, str)>` "
                        "(returning ordered `(upstream_addr, upstream_model)` pairs), `priv fn config_model_list(cfg: FileGatewayConfig) -> str`, and `priv fn providers_json(cfg: FileGatewayConfig) -> str`.\n"
                        "Add at least 2 Blood unit tests in providers.blood (so total executed tests >= 24) testing JSON config parsing, ordered target resolution, and providers_json. "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["providers_cfg"],
                    "allowed": ["main.blood", "forward.blood", "config.blood", "providers.blood", "auth.blood", "api.blood"],
                    "checks": M8_ALL,
                    "review": True,
                    "goal": (
                        "Wire multi-upstream config (`--config FILE`), ordered failover, and `GET /api/providers` on Blood 0.0.25 (0 errors, 0 warnings, 0 advice lint!):\n"
                        "1) Support `--config FILE` in CLI parsing (optional `--listen` / `--state` CLI flags override config values; all existing M1-M7 CLI forms MUST keep working unchanged).\n"
                        "2) In forward.blood, add multi-target failover forwarding: iterate through ordered `(upstream_addr, upstream_model)` targets; "
                        "for each target, connect and send the request (rewriting top-level `\"model\"` via `rewrite_model_field` and sending `Host: <upstream_addr>`). "
                        "CRITICAL streaming/buffering rule: ONLY buffer/inspect the upstream HTTP status line when `has_fallback` is true (i.e. `i + 1 < targets.len()`). "
                        "When `has_fallback` is false (single target or last fallback), stream every recv byte to the client IMMEDIATELY without waiting for `\\r\\n` (the `length` and `chunked` checks send only the first 13 bytes `HTTP/1.1 200 ` and require immediate unbuffered forwarding!). "
                        "When `has_fallback` is true: if connect fails, upstream closes before headers, or status is `502`/`503`/`504`, close that upstream and transparently try the next target; once a non-retryable status line arrives, immediately forward all received bytes + stream the remainder with single-Poll reuse and exact framing. "
                        "If all targets fail to connect, return `502 Bad Gateway`.\n"
                        "3) Serve `GET /v1/models` with all configured route model names, and `GET /api/providers` (authenticated in `--state` mode) returning `{\"upstreams\":[...],\"routes\":[...]}`.\n"
                        "Pass all 35 checks (`M8_ALL`) with `blood --json lint` at `count: 0` (0 errors, 0 warnings, 0 advice). "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m9-tokens-ratelimit": {
            "width": 2,
            "check_seconds": 85,
            "toolchain_version": "0.0.25",
            "checks": M9_ALL + ["m9_usage_unit", "m9_store_unit"],
            "jobs": [
                {
                    "id": "usage_parser",
                    "depends_on": [],
                    "allowed": ["usage.blood"],
                    "checks": ["build", "route", "m9_usage_unit"],
                    "review": False,
                    "goal": (
                        "Create usage.blood only (namespace mini_proxy) on Blood 0.0.25 (use `priv fn` for helpers to avoid `unwired_export` warnings in Wave 1!).\n"
                        "Implement:\n"
                        "- `pub struct TokenUsage { pub prompt_tokens: u64 = 0, pub completion_tokens: u64 = 0, pub total_tokens: u64 = 0 }`.\n"
                        "- `priv fn extract_usage(payload: str) -> Option<TokenUsage>`: parses OpenAI JSON `\"usage\":{\"prompt_tokens\":...,\"completion_tokens\":...,\"total_tokens\":...}` "
                        "from either a plain JSON body OR SSE `data: {...}` lines (taking the last usage object found).\n"
                        "- `priv fn rpm_allows(rpm_limit: u64, window_start: u64, window_count: u64, now_secs: u64) -> (bool, u64, u64)`: "
                        "if `rpm_limit == 0` allows; if `now_secs >= window_start + 60` resets window to `(true, now_secs, 1)`; else if `window_count < rpm_limit` returns `(true, window_start, window_count + 1)`; else `(false, window_start, window_count)`.\n"
                        "Add at least 4 unit tests in usage.blood (total executed >= 26) testing JSON usage extraction, SSE usage extraction, and RPM window limits. "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                    ),
                },
                {
                    "id": "store_usage",
                    "depends_on": [],
                    "allowed": ["store.blood"],
                    "checks": ["build", "route", "accounts_auth", "m9_store_unit"],
                    "review": False,
                    "goal": (
                        "Edit store.blood only (namespace mini_proxy) on Blood 0.0.25 (keep 0 lint warnings/errors!).\n"
                        "1) Extend `VirtualKey` with default-valued fields (backward-compatible JSON!): "
                        "`pub prompt_tokens: u64 = 0`, `pub completion_tokens: u64 = 0`, `pub total_tokens: u64 = 0`, "
                        "`pub max_tokens: u64 = 0`, `pub rpm_limit: u64 = 0`, `pub window_start: u64 = 0`, `pub window_count: u64 = 0`.\n"
                        "2) Add `@derive(std.Json) pub struct RequestLog { pub id: u64, pub key_id: u64, pub team_id: u64, pub model: str, pub status: u64, pub prompt_tokens: u64 = 0, pub completion_tokens: u64 = 0, pub total_tokens: u64 = 0, pub timestamp: u64 = 0 }` "
                        "and add `pub request_logs: Vec<RequestLog> = []` to `GatewayState` (keeping existing JSON decoding backward compatible!).\n"
                        "Add at least 3 unit tests in store.blood (total executed >= 25) verifying VirtualKey token/RPM defaults and RequestLog JSON round-trip. "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["usage_parser", "store_usage"],
                    "allowed": ["main.blood", "forward.blood", "store.blood", "auth.blood", "usage.blood", "api.blood"],
                    "checks": M9_ALL,
                    "review": True,
                    "goal": (
                        "Wire token usage accounting, `max_tokens` and `rpm_limit` enforcement (`429`), and team-scoped `GET /api/governance/logs` on Blood 0.0.25:\n"
                        "1) Accept optional `max_tokens` and `rpm_limit` on `POST /api/virtual-keys` and persist them.\n"
                        "2) On authorized `/v1/chat/completions` & `/v1/embeddings` in `--state` mode:\n"
                        "   - Before forwarding, check `max_requests`, `max_tokens` (`max_tokens > 0 && total_tokens >= max_tokens`), and `rpm_limit` via `rpm_allows(...)` → return `429 Too Many Requests` if exceeded!\n"
                        "   - While forwarding/streaming, inspect response bytes incrementally (keep memory bounded — e.g. keep last 16 KiB tail or inspect `data:` lines as they pass) and extract `TokenUsage` via `extract_usage`.\n"
                        "   - After forwarding finishes, persist updated `prompt_tokens`/`completion_tokens`/`total_tokens` on the key AND append a `RequestLog` entry (capped at last 500 entries).\n"
                        "3) Include `prompt_tokens`, `completion_tokens`, `total_tokens`, `max_tokens`, `rpm_limit` in `GET /api/governance/usage`.\n"
                        "4) Serve `GET /api/governance/logs` → `200 OK` `{\"logs\":[...]}` (admins see all; members see ONLY logs for teams they belong to!).\n"
                        "Pass all 38 checks (`M9_ALL`) with `blood --json lint` at `count: 0` (0 errors, 0 warnings, 0 advice). "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
        "m10-admin-console": {
            "width": 2,
            "check_seconds": 85,
            "toolchain_version": "0.0.25",
            "checks": M10_ALL + ["m10_lifecycle_unit"],
            "jobs": [
                {
                    "id": "admin_console",
                    "depends_on": [],
                    "allowed": ["admin_ui.blood"],
                    "checks": ["build", "route", "admin_ui", "admin_console_v2"],
                    "review": False,
                    "goal": (
                        "Upgrade admin_ui.blood only on Blood 0.0.25 (zero lint findings, zero external URLs, strict DOM `.textContent` rendering—never `innerHTML`!).\n"
                        "Build a sleek, accessible dark-mode app-shell Admin Console branded **Bloodfrost** (`Bloodfrost · Admin Console`) served by `admin_html_response()` with:\n"
                        "- Grouped sidebar navigation (`Overview`, `Gateway`: Providers & Routing / Virtual Keys, `Access`: Teams & Models / Users, `Observability`: Usage & Budgets / Request Logs / Audit Logs, plus Account footer with Change Password & Sign Out)\n"
                        "- WCAG AA tokens matching the Bloodfrost landing page (`--bg: #090b10`, `--panel: #10141e`, `--primary: #cf3036`, `--frost: #93c5fd`, `--control-border: #62728e`, `--focus: #93c5fd`, `--sans: \"Inter\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif`), embedded inline Bloodfrost SVG logo lockup + favicon data URI, `:focus-visible` rings, `aria-current=\"page\"`, tabular-nums on numeric columns, and mobile-safe layout (`.shell { grid-template-columns: 232px minmax(0, 1fr); }`, `.table-wrap { overflow-x: auto; }`)\n"
                        "- Hardened interaction lifecycle: shared `resetSessionUI()` clearing secrets/forms/state and invalidating in-flight requests on sign-out or 401; structured `api()` errors preserving HTTP `status` (do NOT log out on 401 from `/api/auth/change-password`!); shared `copyText()` with read-only textarea fallback over plain HTTP; native `<dialog id=\"confirm-dialog\">` confirmations for Revoke Key, Rotate Key, and Disable/Enable User; pending/disabled state on all submit buttons\n"
                        "- Real HTML data tables, KPI summary cards, toggleable `/v1/models` chips for teams, one-time secret banner on create/rotate, and First-run setup tab on Sign-In wired to:\n"
                        "- `/api/auth/bootstrap`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/change-password`\n"
                        "- `/api/users` (list/create/enable-disable via `PUT /api/users/{id}/status`)\n"
                        "- `/api/teams` (list/create with toggleable `/v1/models` chips + add member dropdown)\n"
                        "- `/api/virtual-keys` (list/create with `max_requests`/`max_tokens`/`rpm_limit`, inline rotate `POST /api/virtual-keys/{id}/rotate` & revoke `DELETE /api/virtual-keys/{id}`)\n"
                        "- `/api/providers` (visual upstream & failover routing table)\n"
                        "- `/api/governance/usage`, `/api/governance/logs`, `/api/governance/audit-logs`\n"
                        "Keep exact Content-Length and update unit tests in admin_ui.blood. "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                    ),
                },
                {
                    "id": "lifecycle_store",
                    "depends_on": [],
                    "allowed": ["store.blood"],
                    "checks": ["build", "route", "accounts_auth", "m10_lifecycle_unit"],
                    "review": False,
                    "goal": (
                        "Edit store.blood only on Blood 0.0.25 (keep 0 lint warnings/errors!).\n"
                        "Add `pub disabled: bool = false` to `User` (default `false` for backward-compatible JSON) and add unit tests verifying `disabled` defaults to false and round-trips cleanly in JSON (total executed tests >= 28). "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                    ),
                },
                {
                    "id": "integration",
                    "depends_on": ["admin_console", "lifecycle_store"],
                    "allowed": ["auth.blood", "store.blood", "main.blood", "api.blood", "admin_ui.blood"],
                    "checks": M10_ALL,
                    "review": True,
                    "goal": (
                        "Wire account & key lifecycle routes into auth.blood on Blood 0.0.25:\n"
                        "1) `POST /api/auth/change-password` (`{\"current_password\",\"new_password\"}`): authenticated user only; verify `current_password` with `verify_password`, "
                        "reject wrong password with `401`, otherwise generate fresh salt + Argon2id hash, persist, and record `user.password_change` audit entry.\n"
                        "2) `PUT /api/users/{id}/status` (`{\"disabled\":true|false}`): admin only (`403` for members); updates `user.disabled`, records audit entry. "
                        "Disabled users MUST be rejected (`403`) on `POST /api/auth/login`, and `principal()` MUST reject sessions belonging to disabled users (`401`/`403`)!\n"
                        "3) `POST /api/virtual-keys/{id}/rotate`: admin or member of key's team only (`403` for other teams); generates a new `vk_blood_` secret, updates `secret_hash` (immediately invalidating old key), "
                        "records `key.rotate` audit entry, and returns `200 OK` `{\"id\",\"team_id\",\"name\",\"key\":\"vk_blood_...\"}`.\n"
                        "Pass all 41 checks (`M10_ALL`) with `blood --json lint` at `count: 0` (0 errors, 0 warnings, 0 advice). "
                        + SHARED.replace("Blood 0.0.21", "Blood 0.0.25")
                        + " "
                        + REVIEW_SCOPE
                    ),
                },
            ],
        },
    }


def write_checker(check_path: Path, mode: str, toolchain: str, version: str, suite_src: str, runner_in: str) -> None:
    script = (
        f"#!/bin/bash\nset -euo pipefail\n"
        f"mode={shlex.quote(mode)}\n"
        f"toolchain={shlex.quote(toolchain)}\n"
        f"version={shlex.quote(version)}\n"
        f"oracle() {{ cat <<'END_PY'\n"
        f"{suite_src}\n"
        f"END_PY\n"
        f"}}\n"
        f"{runner_in}\n"
    )
    check_path.write_text(script, encoding="utf-8")
    check_path.chmod(0o500)


def main() -> int:
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--milestone", required=True)
    parser.add_argument("out_dir")
    parser.add_argument("source_dir")
    args = parser.parse_args()

    specs = milestone_specs()
    if args.milestone not in specs:
        sys.exit(f"Unknown milestone: {args.milestone}")
    spec = specs[args.milestone]

    here = Path(__file__).resolve().parent
    out = Path(args.out_dir).expanduser()
    src = Path(args.source_dir).expanduser().resolve(strict=True)
    if out.exists():
        sys.exit(f"Output directory already exists: {out}")

    runner_dir = Path(os.environ.get("FX_RUNNER_DIR", Path.home() / "dev/fx-runner")).expanduser().resolve()
    req_ver = spec.get("toolchain_version", "0.0.21")
    default_tc = Path.home() / ".blood" / "toolchains" / f"v{req_ver}"
    toolchain = Path(os.environ.get("BLOOD_HOME_DIR", str(default_tc))).expanduser().resolve()
    blood_bin = toolchain / "blood"
    ver_env = os.environ.copy()
    ver_env["TERM"] = "dumb"
    version = subprocess.check_output([str(blood_bin), "--version"], text=True, env=ver_env).strip().splitlines()[0]
    if not version.startswith(f"blood {req_ver} "):
        sys.exit(f"Expected blood {req_ver}, got {version!r}")

    seconds = int(os.environ.get("FX_PLANNER_SECONDS", "10800"))
    (out / "checks").mkdir(parents=True)
    (out / "plans").mkdir(parents=True)
    out = out.resolve()

    suite_src = (here / "accept_suite.py").read_text(encoding="utf-8")
    runner_in = (here / "check_runner.in").read_text(encoding="utf-8")
    for mode in spec["checks"]:
        write_checker(out / "checks" / mode, mode, str(toolchain), version, suite_src, runner_in)

    driver = str(runner_dir / "drivers" / "fx")
    relay = str(runner_dir / "drivers" / "relay.mjs")
    preflight = str(runner_dir / "drivers" / "preflight")
    skip_preflight = os.environ.get("FX_SKIP_PREFLIGHT") == "1"

    queue_jobs = []
    for job in spec["jobs"]:
        jid = job["id"]
        reviewer = "mistral-5-nano" if job.get("review") else ""
        plan = {
            "goal": job["goal"],
            "source": str(src),
            "driver": driver,
            "driver_files": [relay],
            "builder": "mistral-5-nano",
            "reviewer": reviewer,
            "require_review": bool(job.get("review")),
            "investigator": "mistral-5-nano",
            "provider": "vllm",
            "effort": "high",
            "builder_effort": "high",
            "reviewer_effort": "max",
            "investigator_effort": "high",
            "seconds": seconds,
            "turn_seconds": 720,
            "check_seconds": spec.get("check_seconds", 65),
            "max_attempts": 24,
            "stall_limit": 10,
            "width": 1,
            "allowed": job["allowed"],
            "checks": [
                {"id": cid, "command": str(out / "checks" / cid)}
                for cid in job["checks"]
            ],
        }
        plan_path = out / "plans" / f"{jid}.json"
        plan_path.write_text(json.dumps(plan, indent=2) + "\n", encoding="utf-8")
        if not skip_preflight:
            subprocess.run([preflight, str(plan_path)], check=True)
        queue_jobs.append(
            {
                "id": jid,
                "plan": str(plan_path),
                "depends_on": job["depends_on"],
            }
        )

    queue = {
        "runner": str(runner_dir / "fx-runner"),
        "width": spec["width"],
        "seconds": seconds,
        "integration": "integration",
        "jobs": queue_jobs,
    }
    queue_path = out / "queue.json"
    queue_path.write_text(json.dumps(queue, indent=2) + "\n", encoding="utf-8")
    print(str(queue_path))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
