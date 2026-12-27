# Changelog

All notable changes to Blood Gateway follow [Conventional Commits](https://www.conventionalcommits.org/).

## Unreleased

### Added
- Clean-room Blood 0.0.25 single-binary OpenAI-compatible gateway (M1b–M7 verified): streaming SSE, exact HTTP/1.1 framing, 16 MiB request body limit, single-poller disconnect cleanup, and top-level JSON model alias rewriting.
- Persistent Argon2id accounts, 24h sessions, teams, strict RBAC, `vk_blood_` virtual keys, request budgets (`429`), and durable audit logs.
- Embedded zero-CDN dark-mode admin console (`GET /admin`) hardened for session isolation, structured `401` handling, plain-HTTP clipboard fallback, native `<dialog>` confirmations, WCAG AA contrast, and mobile ergonomics.
- Static landing page (`website/index.html`), repository engineering guidelines (`AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`), and Conventional Commits CI workflow.
