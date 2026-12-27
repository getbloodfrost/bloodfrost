<div align="center">
  <img src="website/assets/bloodfrost-logo-dark.svg#gh-dark-mode-only" alt="Bloodfrost" height="56">
  <img src="website/assets/bloodfrost-logo-light.svg#gh-light-mode-only" alt="Bloodfrost" height="56">
  <br><br>
  <strong>Clean-room, zero-dependency, single-binary OpenAI-compatible LLM gateway written in Blood 0.0.25.</strong>
  <br>
  Streaming SSE · Model Alias Rewriting · Argon2id Accounts · Teams &amp; RBAC · <code>vk_blood_</code> Virtual Keys · Budgets · Embedded Admin Console
  <br><br>
  <a href="https://github.com/getbloodfrost/bloodfrost/actions/workflows/ci.yml"><img src="https://github.com/getbloodfrost/bloodfrost/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-cf3036" alt="Apache-2.0 License"></a>
  <img src="https://img.shields.io/badge/Blood-0.0.25-93c5fd?labelColor=10141e" alt="Blood 0.0.25">
</div>

<br>

> **Pre-alpha security notice:** Bloodfrost is built on Blood 0.0.25, a pre-alpha toolchain whose standard-library cryptography (`std.crypto`) is unaudited. Terminate TLS in a hardened reverse proxy and bind management endpoints to loopback or a private mesh — see [SECURITY.md](SECURITY.md).

## Features

- **OpenAI-Compatible Streaming Proxy** — `POST /v1/chat/completions`, `POST /v1/embeddings`, `GET /v1/models`, `GET /health` with incremental SSE streaming, exact HTTP/1.1 framing, 16 MiB request body limit, and prompt disconnect cleanup.
- **Model Alias Rewriting** — Expose clean aliases (e.g. `local/mistral=mistral-5-nano`) and rewrite only the top-level JSON `model` field on upstream requests.
- **Accounts, Teams & Strict RBAC** — Persistent file-locked state (`--state DIR`), salted Argon2id password hashing, constant-time secret verification, 24h session TTL, team-scoped keys and usage, and admin-only audit logs.
- **Virtual Keys & Budgets** — `vk_blood_`-prefixed keys (friendly for side-by-side reverse-proxy routing) with per-team model allowlists, confirmation-gated revocation, and `429 Too Many Requests` budget caps.
- **Embedded Admin Console** — Self-contained dark-mode console at `GET /admin` with zero external CDN requests, strict `.textContent` rendering, HTTP clipboard fallback, native `<dialog>` confirmations, and WCAG AA contrast.
- **Apache-2.0 Open-Core** — Independently engineered clean-room open-source gateway in Blood with zero external runtime dependencies.

## Quickstart

Requires **Blood 0.0.25** (Linux x86_64 or macOS).

```sh
git clone https://github.com/getbloodfrost/bloodfrost.git
cd bloodfrost/src
TERM=dumb blood check && TERM=dumb blood --json lint && TERM=dumb blood test
blood build --release -o ../bloodfrost
```

Start the gateway pointing at a local or remote OpenAI-compatible inference engine (e.g. `vLLM` on `127.0.0.1:8000`):

```sh
cd ..
./bloodfrost \
  --listen 127.0.0.1:8081 \
  --upstream 127.0.0.1:8000 \
  --models local/mistral=mistral-5-nano \
  --state ~/.local/state/bloodfrost
```

Open `http://127.0.0.1:8081/admin` in your browser, select **First-run setup** to bootstrap the initial administrator, create a team with an allowed model, and issue a `vk_blood_` virtual key. Then send your first request:

```sh
curl -sS http://127.0.0.1:8081/v1/chat/completions \
  -H 'Authorization: Bearer vk_blood_YOUR_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"model":"local/mistral","messages":[{"role":"user","content":"Hello"}]}'
```

## Supported API Endpoints

| Group | Endpoints |
|---|---|
| Gateway | `GET /health`, `GET /v1/models`, `POST /v1/chat/completions`, `POST /v1/embeddings` |
| Auth | `POST /api/auth/bootstrap`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| Governance | `POST/GET /api/users`, `POST/GET /api/teams`, `POST /api/teams/{id}/members`, `POST/GET /api/virtual-keys`, `DELETE /api/virtual-keys/{id}`, `GET /api/governance/usage`, `GET /api/governance/audit-logs` |
| Console | `GET /admin`, `GET /` |

## Open-Core Licensing Model

- **Bloodfrost OSS (this repository):** 100% open source under the **Apache-2.0 License** — including the streaming proxy, multi-upstream failover, accounts, teams, basic RBAC, virtual keys, budgets, request/audit logs, and embedded admin console.
- **Bloodfrost Enterprise (future separate private repository):** Commercial add-ons for large organizations (SSO/SAML/OIDC, SCIM provisioning, multi-node HA clustering, compliance exports, and SLAs) built cleanly on top of the Apache-2.0 core.

## Project Layout

- `src/` — Blood 0.0.25 gateway source & unit tests
- `website/` — Self-contained static landing page (`website/index.html`)
- `milestones/` — Black-box Linux/Bubblewrap acceptance suite & milestone specifications
- `parity/` — Read-only OpenAPI compatibility inventory scanner
- `AGENTS.md` — Engineering, security, and Conventional Commits guidelines

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). All commits and pull request titles follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/).

## License

Apache-2.0 — see [LICENSE](LICENSE). Bloodfrost is an independent clean-room project and is not affiliated with Maxim AI or any third-party gateway vendor.
