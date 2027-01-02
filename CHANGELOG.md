# Changelog

All notable changes to Bloodfrost follow [Conventional Commits](https://www.conventionalcommits.org/).

## Unreleased

### Security
- Upgraded to Blood 0.0.30 and migrated password hashing (Argon2id), WebAuthn passkey verification (ES256, Ed25519 with small-order/non-canonical public-key rejection, RS256), and Ed25519 license verification from unaudited pure-Blood primitives onto Blood's `crypto.Crypto` AWS-LC provider (`crypto.awslc.Live`), with strict ASN.1 DER decoding for ECDSA passkey signatures.
- Clients that disconnect after the upstream begins a successful response without reporting final usage are now charged the fallback token/cost estimate instead of zero.
- Disabling or demoting an administrator now immediately revokes their pending invitations (and any active impersonation sessions), and invitation lookup/acceptance re-checks inviter standing.
- Per-member RPM caps are now enforced at request admission across all of a member's keys in the team regardless of key creation order.
- Ambiguous request framing is refused: bare CR or LF, folded headers, invalid header names, repeated or malformed `Content-Length`, and `Content-Length` with `Transfer-Encoding` return 400. `Transfer-Encoding` alone returns 501.
- Streaming clients can no longer turn off usage reporting with `stream_options`, and successful responses without usage are charged an estimate.
- Plugin route overrides never carry another upstream's credentials. Plugin-authenticated requests obey team model allowlists and appear in request logs. `on_audit` now receives every committed audit entry.
- Unusable password hashing parameters fail closed, password hashing no longer runs under the state lock, and passkey login options evict the oldest challenge instead of refusing new ones.
- Signing out while impersonating ends the administrator session too. Audit entries name the impersonating administrator in `impersonated_by`.
- Session tokens are stored as hashes. Sessions from earlier releases keep working until they expire.
- Member request, token and rate limits are cumulative per team, so replacing a revoked key no longer resets them.
- Bounded every client, upstream and MCP wait, and stopped presenting truncated translated responses as complete.
- Capped keys now reserve estimated tokens while requests are in flight, so concurrent requests cannot overspend the cap.
- Added login throttling per address, an optional `BLOODFROST_BOOTSTRAP_TOKEN`, an 8 to 128 character password policy, session revocation when a user is disabled, and a limit on pending passkey registrations per user.
- Sessions and invitations without an expiry are rejected. New team names must be unique and not purely numeric. MCP `allowed_teams` accepts `id:` and `name:` prefixes, and a bare number matches only a team ID.
- Response cache keys include the resolved targets, usage counters saturate, and blank journal lines are repaired.
- The console neutralizes spreadsheet formulas in CSV exports and discards requests from a previous session. The Bifrost extractor refuses to overwrite its inputs, and the importer skips credentials already active in another team.

### Fixed
- Team and key analytics now include matching requests beyond the first 25,000 SQL rows. The API reports partially processed windows when a large raw query hits its time budget.
- Streaming chat completions to `openai` and `openai_compat` upstreams now send `stream_options.include_usage`, so request logs, budgets, and the Playground record real token counts. Callers receive the extra final usage chunk, whose `choices` array is empty.

### Added
- [Weighted routes and credential pools](docs/routing-rules.md), conditional fallbacks, session affinity, provider RPM caps, nine additional provider profiles and [admin model discovery](docs/discovery.md).
- [Rolling and UTC calendar limits](docs/limits.md) for keys, teams and customer groups, import diagnostics and self-service virtual key quota.
- [Team prompts](docs/prompts.md) with version history, variable previews, explicit deployment and rollback. The [MCP gateway](docs/mcp-catalog.md) can also list upstream prompts and read resources.
- More [native JSON inference endpoints](docs/oss-coverage.md), opt-in [semantic caching](docs/semantic-cache.md) and [OTLP and ClickHouse exports](docs/telemetry.md).
- A [command-line client](docs/cli.md) and a [single-instance Helm chart](charts/bloodfrost/README.md).
- Model routes accept an `aliases` list. All names share grants, pricing, failover and eligible cache entries. Check existing grants and plugin policies before combining routes.
- Overview and Analytics group usage across aliases, including historical requests. Request logs retain the requested name and record the canonical model for new requests.
- **M10 (Lifecycle & Console v2):** Self-service `POST /api/auth/change-password`, admin `PUT /api/users/{id}/status` (disabled login & session rejection), `POST /api/virtual-keys/{id}/rotate` (immediate old-key invalidation), and full multi-section `/admin` console with Providers, Request Logs, and Account password management.
- **M9 (Tokens, RPM & Request Logs):** Incremental JSON + SSE token accounting (`prompt_tokens`, `completion_tokens`, `total_tokens`), `max_tokens` and `rpm_limit` `429` enforcement, and team-scoped `GET /api/governance/logs` (capped at last 500 entries).
- **M8 (Multi-Upstream & Failover):** JSON `--config FILE` multi-upstream definitions, ordered transparent failover on connect failure / `502`/`503`/`504`, and `GET /api/providers`.
- **M1b–M7 (Core & Security):** Clean-room Blood 0.0.25 single-binary OpenAI-compatible gateway (`41/41` black-box checks, `35/35` unit tests, `0` lint findings): streaming SSE, exact HTTP/1.1 framing, 16 MiB request body limit, single-poller disconnect cleanup, Argon2id accounts, 24h sessions, teams, strict RBAC, `bfrost_` virtual keys, and durable audit logs.
- Brand identity (`Bloodfrost` SVG logo suite), static landing page (`website/index.html`), repository engineering guidelines (`AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `t3.json`), and Conventional Commits CI workflow.
