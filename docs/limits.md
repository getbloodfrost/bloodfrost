# Rolling and calendar limits

Add `limits` to a team or virtual key when creating it or using `PATCH`. Existing lifetime limits and RPM remain independent. A request must satisfy every applicable policy. Omit `limits` in an update to preserve it or send `[]` to stop enforcement for that scope.

## Example

A global administrator creates a team through `POST /api/teams`. This policy allows 80 requests and 120,000 tokens in a trailing minute, 500,000 tokens in a trailing hour, $12.50 in a trailing day and $200 in the current calendar month.

```json
{
  "name": "Research",
  "allowed_models": ["chat"],
  "limits": [
    {"window_seconds": 60, "max_requests": 80, "max_tokens": 120000},
    {"window_seconds": 3600, "max_tokens": 500000},
    {"window_seconds": 86400, "max_cost_microusd": 12500000},
    {"calendar": "month", "max_cost_microusd": 200000000}
  ]
}
```

A policy accepts up to eight distinct windows. Choose a rolling duration of 1 through 31,536,000 seconds with `window_seconds`, or specify a UTC `calendar` period and omit `window_seconds` or set it to zero. A rolling day and a calendar day can run together. To set a calendar period in Teams or Virtual Keys, click **Add window** and choose a calendar option under **Unit**.

| Calendar value | Reset at 00:00 UTC |
| --- | --- |
| `day` | Every day |
| `week` | Each Monday |
| `month` | First day of each month |
| `quarter` | January 1, April 1, July 1 and October 1 |
| `year` | January 1 |

Limits are unsigned integers. Zero or an absent cap leaves that measure unrestricted. Each window must specify at least one positive cap. One US dollar is 1,000,000 micro-USD.

To share a customer budget, create a root team with that budget. Then send `{"parent_team_id":42}` to `PATCH /api/teams/17`, where 42 is the root team's ID. The root's limits apply collectively to its direct keys and all child teams. Children can also set their own limits. Membership, permissions, model grants and access to logs stay separate. A team can have one parent, parents cannot be nested, and parent teams with attached children cannot be deleted. Send `{"parent_team_id":0}` to detach a team. Only global administrators can manage teams and see parent IDs and team-wide usage.

A team admin or global admin can apply a narrower limit on a key through `PATCH /api/virtual-keys/{id}`:

```json
{"limits": [{"window_seconds": 3600, "max_cost_microusd": 500000}]}
```

## Accounting

- A window counts activity from when it is configured. Usage for the same scope and window survives cap changes, key rotation, revocation and graceful restart. Disabling a limit does not reset existing unexpired usage. Requests count at admission. Token and cost usage count at completion under the then-current policies. For example, a request admitted just before midnight UTC and completed after midnight counts against the first day’s request limit and the second day’s token and cost limits. Changing between rolling and calendar periods selects a different counter. Charges do not transfer between counters.
- Speech, image generation, OCR and video requests under a spend cap return HTTP 403 with `unsupported_unit_pricing`. Without explicit upstream usage the gateway charges zero tokens for these requests and input-count queries. All still count against request limits. A key under a cost limit needs a configured model price for token-priced inference. Set `input_cost_per_1m_usd` and `output_cost_per_1m_usd` on each route. If both are zero or missing, inference returns HTTP 403 with `model_price_required`. MCP calls count toward request limits and do not require model prices.
- In-flight estimates reserve tokens and spend within the gateway process. Successful responses without reported token counts use the gateway estimate. Costs use the same integer micro-USD rounding as the request logs. A cache hit counts as a request with no new upstream spend. The final admitted response can exceed its estimate, so these controls cannot guarantee a provider invoice ceiling.
- Rolling windows up to 120 seconds track each second. Longer rolling windows use at most 121 time buckets each. Each bucket expires a full window after its last charge. For example, an hourly window may hold earlier usage for up to 29 extra seconds. Calendar windows keep a single bucket for the active period and release all its charges at the boundary. All windows are independent of log retention.
- Usage follows [gateway persistence and buffering](console-v2-api.md#persistence--request-logs). A hard shutdown may lose unflushed charges. Multiple processes do not see each other's in-flight reservations.

## Inspecting limits

`GET /api/teams`, `GET /api/virtual-keys` and `GET /api/governance/usage` include the configured `limits`. Each key shows its own `limit_usage` and global administrators see the corresponding aggregate on each team. A row contains `window_seconds`, `requests`, `total_tokens`, `cost_microusd` and `next_expiry_at`. Calendar rows also include `calendar` and return zero for `window_seconds`. Identify a row by both fields. The `next_expiry_at` value is the first Unix second when some usage expires, or zero for an empty window.

When an admission exceeds a cap the gateway returns HTTP 429 with `window_request_exceeded`, `window_token_exceeded` or `window_cost_exceeded`. A rejected admission does not increment a window.

## Importing existing policies

Run a dry run before applying an export to a new state directory.

```sh
bloodfrost import-bifrost --input export.json --state ./state --dry-run
bloodfrost import-bifrost --input export.json --state ./state
```

Review the JSON report's `skipped` list before enabling traffic. Following the [Bifrost governance schema](https://docs.getbifrost.ai/deployment-guides/config-json/governance), each entry in `governance.budgets` can name one owner with `team_id`, `virtual_key_id` or `customer_id`. IDs match within their own entity type. For example, both budgets below apply to the same team.

```json
{
  "governance": {
    "teams": [{"id": "sales", "name": "Sales", "allowed_models": ["chat"]}],
    "budgets": [
      {"id": "short", "team_id": "sales", "max_limit": 2.50, "reset_duration": "1h"},
      {"id": "long", "team_id": "sales", "max_limit": 14, "reset_duration": "1d"}
    ]
  }
}
```

Bloodfrost can also read inline `budgets` and `rate_limits` arrays on customers, teams and virtual keys. It combines these with singular `budget` and `rate_limit` objects and references via `budget_id` and `rate_limit_id`. An inline budget needs no ID. If it names an owner, both the owner type and ID must match the enclosing record. An explicit catalog budget owner takes precedence over a conflicting reference.

A budget’s `max_limit` is in dollars and is rounded to the nearest micro-USD. Request and token limits are imported independently. The strictest positive cap for each measure wins when multiple policies cover the same window. A one-minute key request limit uses the separate `rpm_limit` counter, which also takes the smallest positive cap.

The importer processes rate limits first, then budgets. For each kind, it processes the singular object, the array in order and then the catalog. It keeps up to eight distinct windows. Later entries can still tighten those windows. The report identifies excess and malformed entries by owner and zero-based position, such as `Sales/budgets[2]`. Review skips even when the owner imported successfully.

For owners with [Bifrost calendar alignment](https://docs.getbifrost.ai/features/governance/budget-and-limits) enabled (`"calendar_aligned": true` on a customer, team or virtual key), `1d`, `1w`, `1M`, `1Q` and `1Y` become calendar windows. This applies to request, token and spend limits independently. Quarterly budgets may set `reset_config.quarter_start_month` to 1, 4, 7 or 10, which all share the same reset dates. Other fiscal calendars appear in the skip report.

A missing or null owner alignment defaults to rolling. If a customer, team or virtual key has a non-boolean alignment value, the importer reports and skips the owner and any teams or keys that depend on that invalid owner. Correct the source before retrying.

As a compatibility extension, Bloodfrost also accepts a boolean `calendar_aligned` on an individual budget in an export, including inline budgets. An explicit `true` or `false` overrides the owner for that budget alone. An absent or null value inherits the owner setting. A malformed override causes the importer to report and skip the budget. The SQLite extractor preserves the distinction between absent and explicit false. Request and token limits continue to follow the owner.

Other durations use one positive integer with a suffix of `s`, `m`, `h`, `d` or `w`, up to 365 days. For example, `24h` and `7d` remain rolling even on an aligned owner. Bloodfrost counts trailing usage for these durations. A fixed reset anchored to first use can release capacity on a different schedule. Unaligned months, quarters and years appear in the skip report. Imported caps start with an empty history. Existing log and lifetime-counter imports work independently.

A customer ID with a supported policy creates a root team named `customer:<name>`. Its teams share that policy and customer-only keys attach directly to the root. A customer-only key with no explicit supported models is skipped to avoid inheriting another key's grants. Customer records with no supported policy are skipped. Existing team and key policies stay unchanged on re-import. Resolve reported name conflicts and missing links before using the imported keys. Each owner gets its own usage window. To pool a budget across teams, assign the budget to their common parent.

Use `--dry-run` and review `skipped` before migrating. A malformed policy catalog or a non-string policy reference appears in the report and can leave an imported key without the intended cap.

The report lists budgets and rate limits that no newly imported owner consumed. It also identifies ambiguous owners, unsupported provider and model policies, and extra windows beyond the eight-window limit. This includes provider-specific `rate_limit_id` references even when a key independently uses the same rate limit. Configure replacement policies before enabling affected keys. For SQLite migrations, regenerate the export with the current extractor so owner alignment, budget ownership, fiscal settings and provider references survive extraction.

Configure route prices before using imported spend limits. Only requests admitted with a gateway key, including Playground calls, participate in key-based accounting. A plugin-only identity without a virtual key cannot charge a shared limit. It is denied access to a team with active team or parent limits. Use native key admission for those teams.

## Check your own key

Send `GET /api/governance/virtual-keys/quota` with the inference key in the usual authorization header, or run `tools/bloodfrostctl.py quota`. This read works even after a limit has been reached. It does not consume quota. A missing, revoked or unrecognized key receives HTTP 401. An expired key receives HTTP 403. Browser sessions cannot be used for this endpoint.

The response shows the key's lifetime request and token totals and caps, cost in micro-USD, in-flight token reservations, RPM usage and reset time, and corresponding `limits` and `limit_usage` entries. Unix timestamps use seconds. A zero RPM reset time means there is no active RPM window. A zero cap means unlimited. The first expiry in a rolling window can release only a portion of the usage.

Shared team and customer caps can still block a request. Their totals, sibling traffic and management metadata are private. Reservations are local to the gateway process. Shared file storage reports persisted usage without in-flight reservations.
