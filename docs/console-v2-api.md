# Console v2 API

CLI clients can send `Authorization: Bearer <session_token>` on these routes in a stateful deployment. Send JSON bodies and use Unix seconds for timestamps. [OpenAPI schemas](openapi.json) define the wire types. All examples below use synthetic data.

Global admins see all keys, usage and request logs. Team admins see their teams' records, including legacy shared keys. Members see only keys they own in their current teams. The same scope applies to counts, detail lookups and time series.

## Browser sessions and passkeys

At startup the console checks `GET /api/auth/status` and requests `GET /api/auth/me` only when `authenticated` is true. Changing a password revokes the user’s other sessions. Successful bootstrap, invite acceptance, signup, password login and passkey login set a host-only `bf_session` cookie with `Path=/`, `HttpOnly`, `SameSite=Lax` and a 24-hour lifetime. The JSON token remains available to CLI clients. An explicit bearer token takes precedence. Logout revokes the session and expires the cookie. Virtual keys still require an explicit request header.

Set `BLOODFROST_BOOTSTRAP_TOKEN` to stop anyone who can reach a fresh gateway from claiming the administrator account. `POST /api/auth/bootstrap` then needs the same value in `X-Bootstrap-Token` and otherwise returns `403 bootstrap_token_required`. The console form does not send this header, so create the first administrator with a CLI request. Leave the variable unset to keep first-run setup open.

New passwords must have 8 to 128 characters. Ten failed password logins for one address within five minutes return `429 rate_limited` for that address until the failures age out. Addresses compare without regard to case. Passkey sign-in stays available. Disabling a user revokes that user's sessions permanently, including any impersonation sessions, and revokes any pending invitations they created.

Terminate TLS at a trusted reverse proxy. Restrict access to the gateway listener, validate the public hostname, preserve the external `Host` including any nondefault port, and overwrite `X-Forwarded-Proto` with the actual scheme. Bloodfrost uses `https` to set `Secure`. Serve the console on a dedicated, trusted origin. For cookie mutations, send `X-Bloodfrost-CSRF: 1` or JSON content type. The browser must supply a matching Origin or same-origin Fetch Metadata (`same-origin` or `none`). Conflicting signals return `403 csrf_rejected`.

Choose **Account menu → Passkeys** to register, rename or delete a passkey. The RP ID is the hostname without the port. Different subdomains need separate registrations. Each ceremony also checks the exact origin, including the scheme and nondefault port. Use HTTPS in production. Local development accepts HTTP on localhost or 127.0.0.1, subject to browser support.

| Method and path | Request and result |
| --- | --- |
| `POST /api/auth/passkey/register/options` | Signed-in user. Returns creation options with a five-minute, single-use `challenge_id`. |
| `POST /api/auth/passkey/register/verify` | Send `challenge_id`, `name` and `response` containing `clientDataJSON`, `attestationObject` and optional `transports`. Returns 201 with metadata. |
| `POST /api/auth/passkey/login/options` | Send an optional `email` to restrict verification to that account. All email-scoped requests return an empty `allowCredentials` list to keep credential IDs private. Returns assertion options and `challenge_id`. |
| `POST /api/auth/passkey/login/verify` | Send `challenge_id`, `credential_id` and `response` containing `clientDataJSON`, `authenticatorData`, `signature` and `userHandle`. Discoverable login requires the user handle. Returns a session. |
| `GET /api/auth/passkeys` | Lists the current user's passkey metadata across domains. |
| `PATCH /api/auth/passkeys/{id}` | Send a nonempty `name` for an owned passkey. |
| `DELETE /api/auth/passkeys/{id}` | Delete an owned passkey. Global admins may delete any passkey by ID. |

Encode binary fields as unpadded base64url. Request fresh options after any failed verification. Registration requests no attestation and supports ES256, Ed25519 and RS256. Registration and login require user presence and verification. Use a discoverable passkey. For a legacy non-discoverable credential, sign in with a password and register a new passkey. Each ceremony type has its own limit of 512 live challenges, and each user may hold eight pending registrations. When login challenges reach their limit, the oldest one is dropped. Login options allow 600 requests per rolling minute per gateway process. A 429 leaves registration and password sign-in available.

## Administration

Global admins can change a user's role with `PUT /api/users/{id}/role` and a JSON `role` of `admin` or `member`. Demoting the last enabled admin returns `409 last_admin`. Demoting an administrator to `member` revokes their pending invitations and any active impersonation sessions they started. The audit action is `user.role_update`.

Global admins can inspect the running binary's compiled build metadata with `GET /api/system/info`, which returns `version`, `commit`, `short_commit`, `channel`, and `display` (for example `v0.1.0-alpha.66 (6cbd04c)`). The embedded console displays `display` in the sidebar footer for global administrators.

Release update checks are **opt-in and off by default** (and globally disabled whenever `DO_NOT_TRACK` is set to any value other than `0` or `false`). Global admins can inspect update status with `GET /api/system/updates`, enable or disable daily checks with `PATCH /api/system/updates` (`{"enabled":true|false}`, audited as `system.update_checks`; disabling returns `409 update_checks_managed_by_config` when `--check-updates` or `BLOODFROST_CHECK_UPDATES=1` is set), or trigger a check with `POST /api/system/updates/check` (manual checks are audited as `system.update_check`; passing `{"auto":true}` re-checks the current opt-in preference before making any outbound call). `POST /api/auth/bootstrap` also accepts an optional `check_updates` boolean (default `false`, ignored when `DO_NOT_TRACK` is active). When enabled, Bloodfrost runs a daily background check (every 24 hours) sending `GET` to `www.bloodfrost.ai/api/latest-release?client=gateway` (overrideable via `BLOODFROST_UPDATE_URL` for local testing) carrying only `User-Agent: bloodfrost/<version> (<target>; <runtime>)` (`BLOODFROST_RUNTIME=docker|binary`).

Use `POST /api/auth/impersonate` with `{"user_id":2}` to act as an enabled member for up to 30 minutes. The browser receives a temporary `bf_session` and keeps the original session in a second HttpOnly cookie, `bf_admin_session`. The response and `/api/auth/me` include `impersonating` and the administrator’s ID and email in `impersonated_by`. Changes take effect on the member account. Password, passkey and global role changes and nested impersonation are forbidden.

`POST /api/auth/impersonate/stop` revokes the temporary session and restores the original session only if it still belongs to the enabled global admin. An invalid original session clears both cookies. Signing out during impersonation revokes both the temporary session and the administrator session behind it, even when the request carries only the temporary one, and clears both browser cookies. The audit actions are `auth.impersonate_start` and `auth.impersonate_stop`.

Use `POST /api/teams` to create a team and `PUT` or `PATCH /api/teams/{id}` to update it. Omitted fields on update stay unchanged. A new team name must be unique and must not consist only of digits. Existing names stay valid until changed. These controls apply to new keys created by plain members. Team and global admins are exempt.

| Field | Default | Effect |
| --- | --- | --- |
| `members_can_create_keys` | true | False rejects creation with `403 member_key_creation_disabled`. |
| `max_keys_per_member` | 0 | Counts all non-revoked keys owned by that member in this team. At the limit, creation returns `409 key_limit_reached`. |
| `default_key_max_requests` | 0 | Total request ceiling per key, and the basis of the member budget. |
| `default_key_max_tokens` | 0 | Total token ceiling per key, and the basis of the member budget. |
| `default_key_rpm_limit` | 0 | Requests per minute per key, and the basis of the member rate. |

Zero means unlimited on the team. A zero or omitted key limit inherits the corresponding team ceiling. A higher limit returns `403 limit_exceeds_team_policy`. A lower limit is allowed.

A member's budget in a team is the ceiling multiplied by `max_keys_per_member`, or the ceiling itself when that field is 0. Usage of revoked keys and the unused allowance of active keys both count toward it, so revoking a key does not restore what it spent. A new key gets at most the remaining budget. With none left, creation returns `429 member_quota_exhausted`. With `max_keys_per_member` at 0, one key with the full ceiling uses the whole budget, so raise that field to let members hold several such keys. Per-member RPM is enforced at request admission across all of the member's keys in the team (active and revoked, regardless of creation order), and key creation returns `429 member_rpm_exhausted` while that window is full. Revoked keys that never served a request are removed when the member creates another key.

`DELETE /api/teams/{id}` requires a global admin and returns `409 team_has_active_keys` until all keys are revoked. Deletion removes the team from pending invitations and records `team.delete`.

## Keys and usage

| Method and path | Success |
| --- | --- |
| `GET /api/virtual-keys` | 200 `{"keys":[Key]}` |
| `GET /api/governance/usage` | 200 `{"usage":[Key]}` |
| `POST /api/virtual-keys` | 201 one-time secret |
| `PATCH /api/virtual-keys/{id}` | 200 updated Key |
| `POST /api/virtual-keys/{id}/rotate` | 200 one-time secret |
| `DELETE /api/virtual-keys/{id}` | 200 revoked Key |

Create requires `team_id` and `name` and accepts the six optional policy fields listed under PATCH. The one-time response has shape `{"id":17,"team_id":3,"owner_user_id":2,"name":"demo","key":"<one-time secret>"}`. Refresh the list after creation or rotation. The secret and its hash are absent from list, usage and PATCH responses.

A Key has this shape.

```json
{
  "id":17, "key_id":17, "team_id":3, "owner_user_id":2, "name":"demo",
  "key_prefix":"bfrost_ab12cd", "revoked":false,
  "created_at":1700000000, "last_used_at":1700000010, "expires_at":0,
  "allowed_models":["chat"], "requests":3, "max_requests":100,
  "prompt_tokens":12, "completion_tokens":8, "total_tokens":20, "max_tokens":5000,
  "cost_microusd":104,
  "rpm_limit":30, "rpm_used":3, "rpm_reset_at":1700000070,
  "limits":[], "limit_usage":[]
}
```

PATCH accepts any subset of `name`, `max_requests`, `max_tokens`, `rpm_limit`, `expires_at`, `allowed_models` and [`limits`](limits.md). A member can rename an owned key. Any policy edit requires a team or global admin. Omitted fields and usage counters stay unchanged. Zero clears a numeric cap or expiry. Send `"limits":[]` to remove all rolling and calendar limits from this key. Team and parent policies still apply. An empty model list inherits the team list. Otherwise a model must be allowed by both lists. An inactive RPM window reports zero usage and reset time. Legacy keys may have an empty prefix and zero timestamps.

## Playground

`POST /api/playground/chat` accepts this body. The last three fields are optional.

```json
{
  "key_id":17, "model":"chat",
  "messages":[{"role":"user","content":"Hello"}],
  "temperature":0.7, "max_tokens":256, "stream":true
}
```

Choose a key owned by the session user. A global admin can also use an ownerless legacy key. Even global admins cannot use another person's key in the Playground. Use a configured alias that passes both allowlists. Send a nonempty array of messages with roles. The body limit is 16 MiB.

The gateway removes `key_id`, rewrites the model, and returns the normal `/v1/chat/completions` JSON response or incremental `text/event-stream`. Use a streaming POST client. Each admission consumes one request and the applicable RPM allowance. Cache hits incur no additional upstream tokens. Logs retain only metadata and aggregate counts.

## Persistence & Request logs

Bloodfrost supports three pluggable persistence adapters configured via `storage.driver` in config JSON, `--storage <sqlite|postgres|file>`, or `BLOODFROST_STORAGE_DRIVER`:

- **`sqlite` (default when `--state DIR` is set):** Stores control state, indexed `request_logs`, and hourly `analytics_rollups` in `<state_dir>/bloodfrost.db` (owner-only `0600` permissions, WAL mode, standard SQLite 3 format). Defaults to **365-day** retention (`log_retention_days: 365`, `rollup_retention_days: 365`; set `0` for unlimited) with no 5,000-row cap (`retention_limit: 0`). On first startup against an existing legacy `--state DIR`, automatically migrates `state.json`, `request_logs.jsonl`, and `analytics_rollups.json` atomically into SQLite and preserves the original files as `*.pre-sqlite.bak`.
- **`postgres`:** Connects to PostgreSQL via the env var named in `storage.dsn_env` / `--storage-dsn-env` (default `BLOODFROST_DATABASE_URL`; never accepted as plaintext in config JSON) with the same versioned SQL schema, indexed log queries, atomic rollup upserts, and 365-day default retention. Requires no local `--state` directory.
- **`file`:** Legacy flat-file persistence (`state.json`, `request_logs.jsonl`, `analytics_rollups.json`) with file locks and a `--max-logs` ring buffer (default 5,000 rows).

Global administrators can inspect active storage driver, sanitized location (never containing credentials), retention settings, stored log/rollup counts, and oldest retained timestamp via `GET /api/system/storage`.

For legacy `file` mode, stop the gateway gracefully before backing up `state.json` and `request_logs.jsonl` together. Startup migrates legacy records with their original IDs, warns about malformed or truncated journal lines, and retains valid neighboring records. State, journal, temporary, SQLite, and lock files use owner-only permissions (0600).

With one gateway per state directory (and on SQLite/PostgreSQL), admission and completion update in-memory counters with zero DB round-trips on the inference hot path. Management DB endpoints use an 8-slot concurrency bulkhead (`503 storage_busy` when saturated) plus 3s connect/pool and 5s statement timeouts on PostgreSQL so a slow or paused database cannot starve inference workers. The API includes pending usage and logs. Every 250 ms the gateway flushes dirty counters and batches telemetry writes atomically. In `file` mode, compaction runs in the background and the retained window defaults to 5,000 records (`--max-logs COUNT`).

Admin writes remain synchronous and durable. The gateway flushes pending counters before admin mutations and refreshes its in-memory snapshot before returning success so key creation and revocation take effect immediately. SIGTERM and SIGINT stop acceptance and keep flushing usage and logs while active requests finish. After eight seconds, or on a second signal, the gateway flushes once more and closes any connections still open. A crash or forced termination can lose updates since the last successful flush, including budget consumption. A slow or unavailable filesystem can extend this interval.

For `sqlite` and `file` modes, each gateway holds a `server.lock` lease in the state directory. When another gateway joins the same directory, it waits for the first gateway to drain and both switch to synchronous per-request transactions (SQLite `IMMEDIATE` or file locks) to strictly enforce shared request, RPM, and committed token ceilings across processes. In-flight token reservations remain process-local (concurrent unfinished requests on separate gateways do not see each other's in-flight reservations until completion). Stop all gateways using that directory and restart one to resume buffered operation. In `postgres` mode, OSS gateways buffer counters locally per process (flushing every 250 ms), so running multiple OSS instances against the same PostgreSQL database can overshoot tight budgets by the buffered window; multi-node HA budget coordination is provided by Bloodfrost Enterprise.

A key with `max_tokens` reserves an estimate for each request in flight: a quarter of the body size plus the requested output, or 4,096 tokens when the request sets no limit. New requests return `429 token_budget_exceeded` while recorded usage plus reservations reaches the cap. The reservation ends with the request, and the reported usage is charged. When a successful upstream response reports no usage—or when a client disconnects after the upstream begins a successful response before final usage arrives—the gateway charges an estimate instead: a quarter of the request size plus, for text generation, a quarter of the response bytes received up to the requested output limit. Cache hits, failed upstream responses, and requests abandoned before the upstream begins a successful response are not estimated. The last admitted request can still pass the cap, because its real cost is known only at the end. Gateways that share a directory do not see each other's reservations.

### Rolling limits, calendar resets and customer groups

See [window configuration and accounting](limits.md) for `limits`, `limit_usage` and `parent_team_id`. These policies apply in addition to the existing lifetime and RPM caps. [Routing rules and provider limits](routing-rules.md) apply after model authorization. The [inference guide](oss-coverage.md#inference-compatibility) lists the JSON endpoints and SDK paths.

Use `GET /api/governance/virtual-keys/quota` with a virtual key for its [own limits and usage](limits.md#check-your-own-key). A session cannot read this endpoint. Global administrators can use [model discovery](discovery.md) to check one configured upstream.

See [team prompts](prompts.md) for versioned Playground content, publishing, inference and access rules. Explicit saves persist in state, including in zero-log mode.

## Timeouts

| Wait | Limit |
| --- | --- |
| Client request headers | 15 seconds in total, then 408 |
| Client request body | 30 seconds without data, then 408 |
| Upstream connection | 10 seconds |
| Sending the upstream request | 30 seconds in total |
| Upstream headers and first body bytes | 10 minutes, to allow long prefill and non-streaming generation |
| Later upstream body reads | 5 minutes without data |
| Complete MCP exchange per server | 15 seconds |

An upstream that stalls before sending anything leads to the next target or a 502. After output has started, the gateway closes the connection without a normal ending.

`GET /api/governance/logs` without parameters returns `{"logs":[RequestLog],"retention_limit":5000}` by default for all visible retained records. Any supported query selects a page. Use `?page_format=envelope` for the default first page.

- `limit` defaults to 50 and caps at 100. Use the returned `next_before_id` as the exclusive `before_id` cursor and keep filters unchanged.
- `status` matches an exact HTTP code (`200`, `403`, `429`, ...) or status class (`2xx`, `4xx`, `5xx`). `model`, `key_id`, and `team_id` match exactly. `outcome` accepts exact values (`ok`, `upstream_error`, `forbidden`, `rate_limited`, `cancelled`, `error`) or grouped aliases (`served`, `blocked`, `failed`). `since` and `until` include their endpoints. `search` matches a case-insensitive substring in the serialized visible record. URL-encode values.
- Rows sort by timestamp descending, then ID descending. A cursor absent from the filtered records yields an empty page. `total_matched` ignores the cursor. `total_retained` counts visible records before filtering. The default window is 5,000 records across the gateway. Set `--max-logs` to a positive count to change it.
- `GET /api/governance/logs/{id}` returns the single object below or 404 for both missing and inaccessible IDs.

```json
{
  "logs":[{
    "id":91, "request_id":"req_91", "metadata_version":1,
    "timestamp":1700000010, "key_id":17, "team_id":3,
    "endpoint":"/api/playground/chat", "model":"local/chat", "canonical_model":"chat", "upstream":"local",
    "upstream_model":"resolved", "provider":"openai_compat",
    "stream":true, "attempts":2, "failovers":1, "cache_status":"bypass",
    "latency_ms":250, "status":200, "outcome":"ok", "error_code":"",
    "usage_known":true, "prompt_tokens":4, "completion_tokens":6, "total_tokens":10
  }],
  "next_before_id":91, "has_more":true, "total_matched":3, "total_retained":5, "retention_limit":5000
}
```

The final page has `next_before_id: null` and `has_more: false`. Historical records have `metadata_version: 0` and default empty strings, zero numbers and false booleans for missing metadata. Treat `usage_known: false` as unreported usage. Estimated usage counts as known. Cache status is `hit`, `miss`, `bypass` or empty. A hit has no selected upstream and zero attempts.

Outcomes are `ok`, `upstream_error`, `rate_limited`, `forbidden`, `cancelled`, `error` or empty for legacy records. A JSON-RPC error can have HTTP status 200. For aggregated MCP tool lists the first failed server determines the error and status. MCP model labels use recognized method names only. Team MCP grants retain the existing `mcp:*`, `mcp:<name>` and `mcp:<prefix>` rules. A nonempty key allowlist must also grant the server for calls and discovery. In a server's `allowed_teams`, write `id:7` or `name:platform` to match a team ID or name explicitly. A bare number matches only a team ID.

## Time series & grouped analytics

`GET /api/governance/timeseries` (and alias `GET /api/governance/analytics`) accepts `window` (default `24h`), optional single filters (`team_id`, `key_id`, `model`, `provider`, `upstream`, `cache_status`, `user_id`, `status`, `outcome`, `since`, `until`, `search`), multi-ID comparison filters (`team_ids=1,2`, `key_ids=4,7`, `models=a,b`), grouping (`group_by=team|key|model|provider|upstream|user|outcome|none`, default `team`), top-N series count (`top`, default `6`, clamped `1..12`), and sort metric (`metric=tokens|requests|errors|cost`, default `tokens`). Buckets are consecutive, oldest first, ending at the current second. Empty buckets contain zeros.

Choose how to interpret the `model` and `models` filters and group usage with `model_view`.

| View | Behavior |
| --- | --- |
| `requested` (API default) | Match the exact name sent by the client. |
| `route` (Providers) | Group the canonical name and the aliases declared on that route. |
| `canonical` (Overview and Analytics) | Also group legacy pairs such as `local/chat` and `chat` when neither route declares aliases and both have identical ordered targets. This inference affects reporting only. |

Grouped views accept any name in the group. The response includes `model_aliases` pairs with `alias`, `model` and `inferred`. The current configuration applies to historical requests and hourly rollups. Changing or removing aliases can regroup older traffic. The same filters on `/api/governance/logs` preserve each record's original `model`, the route's `canonical_model` at request time (empty for older records and MCP calls), and the actual `upstream_model`.

| Window | Seconds per bucket | Buckets |
| --- | ---: | ---: |
| 1h | 60 | 60 |
| 24h | 3600 | 24 |
| 7d | 21600 | 28 |
| 30d | 86400 | 30 |
| 90d | 86400 | 90 |
| 365d | 86400 | 365 |

SQL analytics reads batches of 25,000 rows and uses published hourly rollups for covered hours where the filters permit. For large raw-only queries the gateway checks a five-second processing budget between additional pages and sets `partial` if it stops early. Older pages are grouped into histogram summaries within each chart bucket after filtering. This can set `summary.rollup_backed` even for one-hour or status-filtered charts. The batch size does not limit request or token totals.

For `24h`, `7d`, `30d`, `90d`, and `365d` (alias `1y`), Bloodfrost transparently supplements retained raw logs with durable hourly rollups (stored in `analytics_rollups` in SQLite/PostgreSQL with 365-day default retention, or `analytics_rollups.json` with 90-day retention in `file` mode) with zero double-counting via monotonic `last_log_id` and non-overlapping hour cutoffs. When older hourly rollups contribute to the window, `summary.rollup_backed` is `true` and latency percentiles blend exact samples with logarithmic rollup histograms.

Routes in config JSON may optionally declare `input_cost_per_1m_usd` and `output_cost_per_1m_usd` (finite numbers in `0..1000000`). Cache hits record `0` cost; non-cached responses record integer `cost_microusd` on `RequestLog` and `VirtualKey`, surfaced as `cost_microusd` and `cost_usd` across analytics summaries, buckets, dimensions, and `GET /metrics`.

`GET /metrics` returns unauthenticated aggregate gateway totals and global latency histograms by default so team names and per-tenant spend are never exposed without consent. Pass a global-admin session (`Authorization: Bearer <token>` or `bf_session` cookie) or enable `"metrics_labeled": true` / `--metrics-labeled` to include dimensional series (`bloodfrost_requests_by_dimension_total`, `bloodfrost_tokens_by_dimension_total`, `bloodfrost_cost_microusd_by_dimension_total`).

The response keeps every legacy field (`window`, `bucket_seconds`, `coverage_start`, `retention_limit`, `partial`, `summary`, `by_model`, `buckets`) and adds:

- Enriched `summary`: `latency_p99_ms`, `cache_hits`, `cache_hit_rate`, `cost_microusd`, `cost_usd`, `active_teams`, `active_keys`, `active_models`, `rollup_backed`.
- Enriched `buckets`: per-bucket `latency_p50_ms`, `latency_p95_ms`, `cache_hits`, `failovers`, `cost_microusd`.
- Enriched `by_model`: `prompt_tokens`, `completion_tokens`, `error_rate`, `latency_p50_ms`, `latency_p95_ms`, `failovers`, `cache_hits`, `cost_microusd`, `cost_usd`.
- Windowed dimensional breakdowns: `by_team`, `by_key`, `by_provider`, `by_upstream`, `by_user` (user emails resolved only for global admins or the caller's own account), `by_outcome`, and `by_cache_status`.
- `group_by` and `grouped_series`: top-N series for the chosen dimension (folding remaining entities into a single `is_other: true` series), each with per-bucket `points` aligned 1:1 with `buckets`.

`coverage_start` is the earliest visible positive timestamp across retained logs and rollups before filtering, or zero. `partial` means visible history starts after the requested window begins or has no dated records. Counts include rejected requests. Errors include HTTP status ≥400 and nonempty outcomes other than `ok`. Error rate is a fraction. Latency uses whole milliseconds and nearest-rank percentiles. Legacy rows and policy rejections lack timing samples.

## Providers

`GET /api/providers` returns the following shape. Only global admins see upstream authorities and MCP addresses. Other viewers get empty strings for `addr` and `endpoint`. The stateless listing is public and masked. `auth_declared` indicates a credential declaration and `auth_configured` indicates a resolved, nonempty credential. Neither flag tests its validity.

```json
{
  "zero_log":true,
  "upstreams":[{"name":"local","addr":"","provider":"openai_compat","tls":false,"auth_declared":true,"auth_configured":false}],
  "routes":[{"model":"chat","aliases":["local/chat"],"targets":[{"upstream":"local","model":"resolved"}]}],
  "mcp_servers":[{"name":"docs","prefix":"docs","endpoint":"","enabled":true}]
}
```

The route’s `model` is the canonical public name listed by `GET /v1/models`. Each optional `aliases` entry accepts another spelling on the same route. Any of those names grants the same route in team and key allowlists. Pricing and eligible cache entries are shared across names within the existing team, key and target scope. Use separate routes for independent policies.

`POST /api/providers/health` requires a global admin. Send `{"upstream":"local"}` for one configured name or `{}`, `{"upstream":"all"}` or `"all"` for all. Unknown names return 400. The gateway makes sequential TCP or verified TLS connections with a three-second connection budget per provider. Host name resolution uses the system resolver. Probes send no inference requests. The response is always an array on success, including for a single upstream.

```json
[{"name":"local","status":"reachable","latency_ms":1,"checked_at":1700000010,"check":"tcp","error_code":""}]
```

Failed probes return `unreachable` and `connect_failed`. Check types are `tcp` and `tls`.

## Audit and errors

`GET /api/governance/audit-logs` requires a global admin. A bare request returns `{"logs":[AuditEntry]}`. Add `limit`, `before_id`, `action`, `search` or `page_format=envelope` for the paged shape below. Ordering, search and pagination follow request logs.

```json
{
  "audit_logs":[{"id":90,"timestamp":1700000005,"actor":"owner@example.test","action":"key.update",
    "target":"17","target_label":"demo","detail":"demo","impersonated_by":""}],
  "next_before_id":null,"has_more":false,"total_matched":1
}
```

`impersonated_by` holds the administrator's email when the change was made while impersonating `actor`, and is empty otherwise.

Management errors use `{"error":{"type":"last_admin","message":"..."}}`. Use `error.type` for branching.

| Status | Error types |
| --- | --- |
| 400 | `invalid_query`, `invalid_window`, `invalid_upstream`, `invalid_request`, `invalid_json`, `invalid_patch`, `invalid_name` |
| 401 | `unauthorized`, `key_expired` |
| 403 | `forbidden`, `key_forbidden`, `model_not_allowed`, `mcp_forbidden` |
| 404 | `not_found`, `model_not_found` |
| 409 | `last_admin` on disabling the last enabled global admin, `key_revoked` on rotating a revoked key |
| 429 | `request_budget_exceeded`, `token_budget_exceeded`, `rpm_exceeded` |
