# Changelog

All notable changes to Bloodfrost follow [Conventional Commits](https://www.conventionalcommits.org/).

## Unreleased

### Fixed
- Streaming chat completions to `openai` and `openai_compat` upstreams now send `stream_options.include_usage` (unless the caller set `stream_options`), so request logs, budgets, and the Playground record real token counts. Callers receive the extra final usage chunk, whose `choices` array is empty.

### Added
- **M10 (Lifecycle & Console v2):** Self-service `POST /api/auth/change-password`, admin `PUT /api/users/{id}/status` (disabled login & session rejection), `POST /api/virtual-keys/{id}/rotate` (immediate old-key invalidation), and full multi-section `/admin` console with Providers, Request Logs, and Account password management.
- **M9 (Tokens, RPM & Request Logs):** Incremental JSON + SSE token accounting (`prompt_tokens`, `completion_tokens`, `total_tokens`), `max_tokens` and `rpm_limit` `429` enforcement, and team-scoped `GET /api/governance/logs` (capped at last 500 entries).
- **M8 (Multi-Upstream & Failover):** JSON `--config FILE` multi-upstream definitions, ordered transparent failover on connect failure / `502`/`503`/`504`, and `GET /api/providers`.
- **M1b–M7 (Core & Security):** Clean-room Blood 0.0.25 single-binary OpenAI-compatible gateway (`41/41` black-box checks, `35/35` unit tests, `0` lint findings): streaming SSE, exact HTTP/1.1 framing, 16 MiB request body limit, single-poller disconnect cleanup, Argon2id accounts, 24h sessions, teams, strict RBAC, `bfrost_` virtual keys, and durable audit logs.
- Brand identity (`Bloodfrost` SVG logo suite), static landing page (`website/index.html`), repository engineering guidelines (`AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, `t3.json`), and Conventional Commits CI workflow.
