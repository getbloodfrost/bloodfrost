# Console v2 API

Use `Authorization: Bearer <session_token>` on these routes in a stateful deployment. Send JSON bodies and use Unix seconds for timestamps. [OpenAPI schemas](openapi.json) define the wire types. All examples below use synthetic data.

Global admins see all keys, usage and request logs. Team admins see their teams' records, including legacy shared keys. Members see only keys they own in their current teams. The same scope applies to counts, detail lookups and time series.

## Keys and usage

| Method and path | Success |
| --- | --- |
| `GET /api/virtual-keys` | 200 `{"keys":[Key]}` |
| `GET /api/governance/usage` | 200 `{"usage":[Key]}` |
| `POST /api/virtual-keys` | 201 one-time secret |
| `PATCH /api/virtual-keys/{id}` | 200 updated Key |
| `POST /api/virtual-keys/{id}/rotate` | 200 one-time secret |
| `DELETE /api/virtual-keys/{id}` | 200 revoked Key |

Create requires `team_id` and `name` and accepts the five optional policy fields below. The one-time response has shape `{"id":17,"team_id":3,"owner_user_id":2,"name":"demo","key":"<one-time secret>"}`. Refresh the list after creation or rotation. The secret and its hash are absent from list, usage and PATCH responses.

A Key has this shape.

```json
{
  "id":17, "key_id":17, "team_id":3, "owner_user_id":2, "name":"demo",
  "key_prefix":"bfrost_ab12cd", "revoked":false,
  "created_at":1700000000, "last_used_at":1700000010, "expires_at":0,
  "allowed_models":["chat"], "requests":3, "max_requests":100,
  "prompt_tokens":12, "completion_tokens":8, "total_tokens":20, "max_tokens":5000,
  "rpm_limit":30, "rpm_used":3, "rpm_reset_at":1700000070
}
```

PATCH accepts a subset of `name`, `max_requests`, `max_tokens`, `rpm_limit`, `expires_at`, `allowed_models`. A member can rename an owned key. Any policy edit requires a team or global admin. Omitted fields and usage counters stay unchanged. Zero clears limits or expiry. An empty model list inherits the team list. Otherwise a model must be allowed by both lists. An inactive RPM window reports zero usage and reset time. Legacy keys may have an empty prefix and zero timestamps.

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

## Request logs

`GET /api/governance/logs` without parameters returns `{"logs":[RequestLog]}` for all visible retained records. Any supported query selects a page. Use `?page_format=envelope` for the default first page.

- `limit` defaults to 50 and caps at 100. Use the returned `next_before_id` as the exclusive `before_id` cursor and keep filters unchanged.
- `status`, `model`, `key_id`, `team_id`, `outcome` match exactly. `since` and `until` include their endpoints. `search` matches a case-insensitive substring in the serialized visible record. URL-encode values.
- Rows sort by timestamp descending, then ID descending. A cursor absent from the filtered records yields an empty page. `total_matched` ignores the cursor. `total_retained` counts visible records before filtering. The latest 500 records are retained across the gateway.
- `GET /api/governance/logs/{id}` returns the single object below or 404 for both missing and inaccessible IDs.

```json
{
  "logs":[{
    "id":91, "request_id":"req_91", "metadata_version":1,
    "timestamp":1700000010, "key_id":17, "team_id":3,
    "endpoint":"/api/playground/chat", "model":"chat", "upstream":"local",
    "upstream_model":"resolved", "provider":"openai_compat",
    "stream":true, "attempts":2, "failovers":1, "cache_status":"bypass",
    "latency_ms":250, "status":200, "outcome":"ok", "error_code":"",
    "usage_known":true, "prompt_tokens":4, "completion_tokens":6, "total_tokens":10
  }],
  "next_before_id":91, "has_more":true, "total_matched":3, "total_retained":5, "retention_limit":500
}
```

The final page has `next_before_id: null` and `has_more: false`. Historical records have `metadata_version: 0` and default empty strings, zero numbers and false booleans for missing metadata. Treat `usage_known: false` as unreported usage. Cache status is `hit`, `miss`, `bypass` or empty. A hit has no selected upstream and zero attempts.

Outcomes are `ok`, `upstream_error`, `rate_limited`, `forbidden`, `cancelled`, `error` or empty for legacy records. A JSON-RPC error can have HTTP status 200. For aggregated MCP tool lists the first failed server determines the error and status. MCP model labels use recognized method names only. Team MCP grants retain the existing `mcp:*`, `mcp:<name>` and `mcp:<prefix>` rules. A nonempty key allowlist must also grant the server for calls and discovery.

## Time series

`GET /api/governance/timeseries` accepts `window` (default `24h`) and optional `team_id`, `key_id` and `model`. Buckets are consecutive, oldest first, ending at the current second. Empty buckets contain zeros.

| Window | Seconds per bucket | Buckets |
| --- | ---: | ---: |
| 1h | 60 | 60 |
| 24h | 3600 | 24 |
| 7d | 21600 | 28 |
| 30d | 86400 | 30 |

The example shows one bucket for brevity.

```json
{
  "window":"24h", "bucket_seconds":3600, "coverage_start":1700000010,
  "retention_limit":500, "partial":true,
  "summary":{"requests":1,"errors":0,"error_rate":0,"prompt_tokens":4,"completion_tokens":6,
    "total_tokens":10,"latency_avg_ms":250,"latency_p50_ms":250,"latency_p95_ms":250,"failovers":1},
  "by_model":[{"model":"chat","requests":1,"errors":0,"total_tokens":10,"latency_avg_ms":250,"latency_samples":1}],
  "buckets":[{"timestamp":1700000000,"requests":1,"errors":0,"prompt_tokens":4,
    "completion_tokens":6,"total_tokens":10,"latency_avg_ms":250,"latency_samples":1}]
}
```

`coverage_start` is the earliest visible positive timestamp before filtering, or zero. `partial` means visible history starts after the requested window begins or has no dated records. Counts include rejected requests. Errors include HTTP status ≥400 and nonempty outcomes other than `ok`. Error rate is a fraction. Latency uses whole milliseconds and nearest-rank percentiles. Legacy rows and policy rejections lack timing samples.

## Providers

`GET /api/providers` returns the following shape. Only global admins see upstream authorities and MCP addresses. Other viewers get empty strings for `addr` and `endpoint`. The stateless listing is public and masked. `auth_declared` indicates a credential declaration and `auth_configured` indicates a resolved, nonempty credential. Neither flag tests its validity.

```json
{
  "zero_log":true,
  "upstreams":[{"name":"local","addr":"","provider":"openai_compat","tls":false,"auth_declared":true,"auth_configured":false}],
  "routes":[{"model":"chat","targets":[{"upstream":"local","model":"resolved"}]}],
  "mcp_servers":[{"name":"docs","prefix":"docs","endpoint":"","enabled":true}]
}
```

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
    "target":"17","target_label":"demo","detail":"demo"}],
  "next_before_id":null,"has_more":false,"total_matched":1
}
```

Management errors use `{"error":{"type":"last_admin","message":"..."}}`. Use `error.type` for branching.

| Status | Error types |
| --- | --- |
| 400 | `invalid_query`, `invalid_window`, `invalid_upstream`, `invalid_request`, `invalid_json`, `invalid_patch`, `invalid_name` |
| 401 | `unauthorized`, `key_expired` |
| 403 | `forbidden`, `key_forbidden`, `model_not_allowed`, `mcp_forbidden` |
| 404 | `not_found`, `model_not_found` |
| 409 | `last_admin` on disabling the last enabled global admin, `key_revoked` on rotating a revoked key |
| 429 | `request_budget_exceeded`, `token_budget_exceeded`, `rpm_exceeded` |
