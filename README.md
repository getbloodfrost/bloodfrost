<div align="center">
  <img src="website/assets/bloodfrost-logo-dark.svg#gh-dark-mode-only" alt="Bloodfrost" height="56">
  <img src="website/assets/bloodfrost-logo-light.svg#gh-light-mode-only" alt="Bloodfrost" height="56">
  <br><br>
  <strong>Clean-room, zero-dependency, single-binary LLM gateway written in Blood 0.0.26.</strong>
  <br>
  OpenAI &amp; Anthropic Translation · 6 Providers · Streaming SSE · MCP Gateway · Virtual Keys &amp; Budgets · Embedded Admin Console
  <br><br>
  <a href="https://github.com/getbloodfrost/bloodfrost/actions/workflows/ci.yml"><img src="https://github.com/getbloodfrost/bloodfrost/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-cf3036" alt="Apache-2.0 License"></a>
  <img src="https://img.shields.io/badge/Blood-0.0.26-93c5fd?labelColor=10141e" alt="Blood 0.0.26">
  <br><br>
  <a href="https://www.bloodfrost.ai/">Website</a> ·
  <a href="https://www.bloodfrost.ai/docs/">Docs</a> ·
  <a href="https://github.com/getbloodfrost/bloodfrost/releases">Releases</a> ·
  <a href="https://www.bloodfrost.ai/migrate/bifrost/">Migrate from Bifrost</a> ·
  <a href="#editions">Enterprise &amp; Cloud</a>
</div>

<br>

> **Pre-alpha security notice:** Bloodfrost is built on Blood 0.0.26, a pre-alpha toolchain whose standard-library cryptography (`std.crypto`) is unaudited. Terminate TLS in a hardened reverse proxy and bind management endpoints to loopback or a private mesh — see [SECURITY.md](SECURITY.md).

## Features

- **6 Providers & Protocol Translation** — Route across `openai`, `anthropic`, `gemini`, `openrouter`, `azure_openai`, and `openai_compat` (vLLM, Ollama) with OpenAI ↔ Anthropic translation between `/v1/chat/completions` and `/v1/messages`, `/v1/embeddings` routing for compatible OpenAI embeddings upstreams, upstream TLS 1.3, incremental SSE streaming, automatic failover on connect failure / `502`/`503`/`504`, and `GET /api/providers`.
- **MCP Gateway** — Expose upstream Model Context Protocol servers through one JSON-RPC endpoint (`POST /mcp`) with per-server tool prefixing and team-scoped access (`allowed_teams`).
- **Accounts, Teams, Passkeys & RBAC** — Zero-DB file-locked state (`--state DIR`) with Argon2id password hashing, HttpOnly cookie sessions, WebAuthn passkeys, team invitations, admin impersonation, global & team admin roles, per-user key/log isolation inside shared teams, and admin-only audit logs.
- **Virtual Keys, Budgets & Rate Limits** — `bfrost_`-prefixed keys with instant rotation, revocation, expiration, per-team/key model allowlists, live JSON + SSE token accounting, and `max_requests` / `max_tokens` / `rpm_limit` (`429 Too Many Requests`) enforcement.
- **Response Cache, Metrics & Metadata-Only Logging** — Bounded in-memory exact-match caching, unauthenticated Prometheus metrics at `GET /metrics`, and metadata-only request logging (with `--zero-log` to enforce metadata-only policy and redact freeform log text).
- **Embedded Admin Console & Playground** — Self-contained `/admin` console (zero external CDN requests) covering Overview, Models & Providers, Virtual Keys, Teams, Users & Invites, Analytics, Request Logs, Audit Logs, Playground, and account Passkeys.

## Performance

Measured 1:1 against a local `0 ms` mock SSE upstream on Linux (AMD Ryzen 9 9950X, encrypted NVMe btrfs), median of 3 trials with **0 errors** and virtual-key auth + persistent governance enabled on both gateways (`v0.1.0-alpha.59` built with Blood `0.0.25` vs `maximhq/bifrost:latest`):

| Concurrency (Streaming SSE) | Bloodfrost VK added TTFB (`p50` / `p99`) | Bifrost VK added TTFB (`p50` / `p99`) | Throughput (Bloodfrost vs Bifrost) | Post-burst RSS (`VmRSS`) |
| --- | ---: | ---: | ---: | ---: |
| `C = 1` | **`+42` / `+67 µs`** | `+403` / `+554 µs` | **`11,698`** vs `2,100 req/s` (**5.6×**) | **`6.1`** vs `293 MiB` |
| `C = 10` | **`+74` / `+232 µs`** | `+585` / `+4,638 µs` | **`41,906`** vs `9,625 req/s` (**4.4×**) | **`7.0`** vs `303 MiB` |
| `C = 50` | **`+235` / `+665 µs`** | `+1,907` / `+5,091 µs` | **`58,976`** vs `15,926 req/s` (**3.7×**) | **`7.3`** vs `329 MiB` (**1/45 the RSS**) |

Both gateways ran over IPv4 loopback with fresh HTTP/1.1 connections and immediate SSE flushes. Short bursts can complete before a 250 ms usage/log flush; admin, user, and key policy mutations remain synchronously `fsync`'d. See [benchmarks/README.md](benchmarks/README.md) for pinned digests, sustained NVMe flush checks, tmpfs results, and one-command reproduction instructions.

## Quickstart

### 1. Install a prebuilt binary

Download a release archive for Linux (`x86_64`, `arm64`) or macOS (`arm64`) from [GitHub Releases](https://github.com/getbloodfrost/bloodfrost/releases) and verify its checksum:

```sh
# Replace VERSION and ARCH (linux-x86_64, linux-arm64, or macos-arm64) as needed
VERSION=0.1.0-alpha.66
ARCH=linux-x86_64
BASE="https://github.com/getbloodfrost/bloodfrost/releases/download/v${VERSION}"
PKG="bloodfrost-${VERSION}-${ARCH}"

# Linux: sha256sum -c -  |  macOS: replace with `shasum -a 256 -c -`
curl -fLO "${BASE}/${PKG}.tar.gz" &&
curl -fLO "${BASE}/SHA256SUMS.txt" &&
grep -F "  ${PKG}.tar.gz" SHA256SUMS.txt | sha256sum -c - &&
tar -xzf "${PKG}.tar.gz" &&
cd "${PKG}"
```

<details>
<summary>Or build from source (requires Blood 0.0.26)</summary>

```sh
git clone https://github.com/getbloodfrost/bloodfrost.git
cd bloodfrost/src
blood pkg fetch
TERM=dumb blood build --release -o ../bloodfrost
cd ..
```

</details>

### 2. Start the gateway

Point Bloodfrost at a local OpenAI-compatible inference engine (for example vLLM on `127.0.0.1:8000` or Ollama on `127.0.0.1:11434`), replacing `mistral-5-nano` with your upstream model ID:

```sh
./bloodfrost \
  --listen 127.0.0.1:8081 \
  --upstream 127.0.0.1:8000 \
  --models local/mistral=mistral-5-nano \
  --state ~/.local/state/bloodfrost
```

For multi-provider failover, response caching, and MCP servers, write a `gateway.json` file (see [Configuration](https://www.bloodfrost.ai/docs/configuration/)), validate it, and start with `--config`:

```sh
./bloodfrost --validate-config gateway.json
./bloodfrost --config gateway.json
```

### 3. Bootstrap and send a request

Open `http://127.0.0.1:8081/admin`. On a fresh state directory, the console opens **Set up Bloodfrost** — use **Create administrator** to bootstrap the initial admin account. If you set `BLOODFROST_BOOTSTRAP_TOKEN` to lock down first-run setup, bootstrap via the API (`POST /api/auth/bootstrap` with `X-Bootstrap-Token`) since the console form does not send that header. Then create a team with an allowed model and issue a `bfrost_` virtual key:

```sh
curl -sS http://127.0.0.1:8081/v1/chat/completions \
  -H 'Authorization: Bearer bfrost_YOUR_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"model":"local/mistral","messages":[{"role":"user","content":"Hello"}]}'
```

See [Getting Started](https://www.bloodfrost.ai/docs/) for OpenAI, Anthropic, Python, and JavaScript client examples.

## Migrating from Bifrost

Bloodfrost includes a zero-dependency importer (`bloodfrost import-bifrost`) that transfers teams, `sk-bf-*` virtual keys (accepted via both `Authorization: Bearer` and `x-bf-vk`), 1-minute RPM limits, usage totals, and request/audit logs into a fresh state directory while reporting every skipped item.

To extract from Bifrost SQLite databases read-only, use [`tools/extract_bifrost.py`](tools/extract_bifrost.py) (Python 3.9+, stdlib-only; available in a source checkout or downloaded separately — not included in release archives). Because the extracted bundle can contain plaintext keys, write it to a private directory with restricted permissions and delete it after verification:

```sh
umask 077
mkdir -p ./bifrost-migration
python3 tools/extract_bifrost.py \
  --config-db /path/to/config.db \
  --logs-db /path/to/logs.db \
  --out ./bifrost-migration/bundle.json

# Preview what transfers vs. what is skipped, then re-run without --dry-run
./bloodfrost import-bifrost \
  --input ./bifrost-migration/bundle.json \
  --state ~/.local/state/bloodfrost-migrated \
  --out-config ./migrated-gateway.json \
  --dry-run
```

See the [Bifrost Migration Guide](https://www.bloodfrost.ai/migrate/bifrost/) for full coverage details and zero-downtime cutover steps.

## Editions

Bloodfrost follows an open-core model: the single-binary gateway in this repository is free under **Apache-2.0**, with commercial self-hosted **Enterprise** and EU-sovereign managed **Cloud** editions layered cleanly on top of the same core.

- **Bloodfrost OSS (`Apache-2.0`)** — Free, zero-DB single-binary gateway with 6 providers, OpenAI ↔ Anthropic translation, MCP gateway, multi-user RBAC, passkeys, virtual keys, budgets, exact-match caching, Prometheus metrics, and the embedded `/admin` console.
- **Bloodfrost Enterprise (`Commercial, Self-Hosted`)** — Commercial plugins compiled into a single native binary for organizations needing OIDC / SAML 2.0 SSO, SCIM 2.0 provisioning & offboarding, organization hierarchies & chargeback budgets, custom RBAC policies, in-flight PII/DLP & prompt guardrails, SIEM/webhook audit exports, multi-node HA clustering, and commercial support.
- **Bloodfrost Cloud (`Managed EU — Early Access`)** — Managed, EU-sovereign hosting on Hetzner infrastructure in Germany, built on Bloodfrost Enterprise in shared multi-tenant or isolated dedicated deployments.

> **Interested in Bloodfrost Enterprise or Bloodfrost Cloud?**
> Contact **[contact@bloodfrost.ai](mailto:contact@bloodfrost.ai)** for commercial licensing, Enterprise evaluation, or Bloodfrost Cloud early access, or see [bloodfrost.ai/#editions](https://www.bloodfrost.ai/#editions).

## Documentation & API

- **[bloodfrost.ai/docs](https://www.bloodfrost.ai/docs/)** — Getting Started, Configuration, API & Metrics, and Architecture guides
- **[docs/console-v2-api.md](docs/console-v2-api.md)** — Console and governance API guide (sessions, passkeys, impersonation, budgets, timeouts, backup/drain semantics)
- **[docs/openapi.json](docs/openapi.json)** — Machine-readable OpenAPI schema
- **[docs/enterprise-architecture.md](docs/enterprise-architecture.md)** — Open-core boundary, plugin hook contract (`src/plugin.blood`), and Ed25519 license format
- **[benchmarks/README.md](benchmarks/README.md)** — Benchmark harness, methodology, and full results

## Project Layout

- `src/` — Blood 0.0.26 gateway source, plugin hook SDK (`src/plugin.blood`), and unit tests
- `web/` — Embedded React + TypeScript `/admin` console (bundled into `src/admin_ui.blood`)
- `docs/` — Console/governance API guide, OpenAPI schema, and enterprise/plugin architecture specifications
- `tools/` — Read-only Bifrost SQLite extractor (`tools/extract_bifrost.py`)
- `benchmarks/` — Reproducible HTTP/SSE throughput, TTFB, and RSS benchmark suite
- `website/` — Static marketing site and hosted documentation (`www.bloodfrost.ai`)
- `AGENTS.md` — Engineering, security, and Conventional Commits guidelines

## Contributing

Bloodfrost is issues-first: file a structured [bug report or feature request](https://github.com/getbloodfrost/bloodfrost/issues/new/choose). Pull requests are accepted from maintainers and invited collaborators. See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and [AGENTS.md](AGENTS.md). All commits and pull request titles follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/).

## License

Apache-2.0 — see [LICENSE](LICENSE). Bloodfrost is an independent clean-room open-source project.
