# Bloodfrost Enterprise Plugin Architecture

This document defines the clean-room open-core architecture, OSS vs. Enterprise feature boundary, Blood `0.0.28` plugin hook contract (`src/plugin.blood`), and signed license/entitlement interface for **Bloodfrost**.

---

## 1. Open-Core Philosophy & Repository Split

Bloodfrost follows a **three-repository open-core topology** comparable to modern high-performance AI gateways while keeping every core operational capability genuinely open source:

- **`getbloodfrost/bloodfrost` (Public — Apache-2.0):** The complete, zero-dependency, single-binary LLM gateway in Blood `0.0.28` — streaming SSE proxy, model alias rewriting, `--config` multi-upstream failover (`GET /api/providers`), Argon2id accounts, teams, basic RBAC, `bfrost_` virtual keys with rotation, live JSON + SSE token accounting & RPM limits, audit/request logs, embedded `/admin` console v2, and the clean-room plugin hook & entitlement SDK (`src/plugin.blood`).
- **`getbloodfrost/bloodfrost-enterprise` (Private — Commercial License):** Commercial enterprise plugins (signed `bflic1` Ed25519 licensing, OIDC/SAML SSO, SCIM 2.0, in-flight PII/DLP & prompt-injection guardrails, custom RBAC policies, multi-node HA clustering, SIEM/webhook compliance exports, federated MCP policies) layered cleanly on top of the unmodified Apache-2.0 `mini_proxy` core package, compiling into a single `bloodfrost-enterprise` native binary.
- **`getbloodfrost/bloodfrost-cloud` (Private — Commercial Managed Cloud):** EU-sovereign multi-tenant control plane and Hetzner Germany infrastructure orchestrating both a shared multi-tenant gateway pool and isolated dedicated single-tenant silos running the `bloodfrost-enterprise` binary.

### Design Principles

1. **Zero Core Dirtying:** Commercial code never forks or patches `forward.blood`, `auth.blood`, `store.blood`, or `admin_ui.blood`. All enterprise behavior plugs into the public, Apache-2.0 hook contract in `src/plugin.blood`.
2. **Zero Overhead for OSS Users:** When no plugins are registered (`PluginPipeline.empty()`), the request hot path checks `plugins.is_empty()` in O(1) and bypasses hook context allocation completely.
3. **Zero Commercial Keys in OSS:** `src/plugin.blood` provides the pure cryptographic envelope verifier (`verify_license_envelope`) taking a caller-supplied Ed25519 public key. Production signing/verification keys live exclusively in `getbloodfrost/bloodfrost-enterprise`.
4. **Fail-Closed Entitlements, Graceful OSS Fallback:** If an enterprise license is missing, invalid, or expired past its grace period, enterprise plugins fail closed and are not registered — while the Apache-2.0 core gateway remains 100% operational.
5. **100% Clean-Room Implementation:** All interfaces, types, wire formats, and tests are original Blood implementations with zero copied third-party code.

---

## 2. OSS vs. Enterprise Feature Boundary

| Capability Area | Bloodfrost OSS (`Apache-2.0`) | Bloodfrost Enterprise (`Commercial`) |
|---|---|---|
| **OpenAI-Compatible Proxy** | `POST /v1/chat/completions`, `POST /v1/embeddings`, `GET /v1/models`, `GET /health`, incremental SSE streaming, exact HTTP/1.1 framing, 16 MiB body cap, disconnect cleanup | Inherits 100% OSS core unmodified |
| **Model Routing & Resilience** | Model alias rewriting (`--models`), multi-upstream routing & 502/503/504 failover | Weighted traffic splitting, latency/cost-aware routing, semantic caching, custom routing rules (`before_route`) |
| **Accounts & Authentication** | Local Argon2id accounts, constant-time secret verification, 24h session TTL, `/api/auth/*`, password lifecycle | **Enterprise SSO**: OIDC (Okta, Entra ID, Google Workspace, Keycloak, Auth0) & SAML 2.0, IdP claim-to-team mapping (`before_auth`, `custom_routes`) |
| **User & Group Provisioning** | Manual/API user & team management (`/api/users`, `/api/teams`, `/api/teams/{id}/members`) | **SCIM 2.0** automated directory sync, group-to-team mapping, instant offboarding & virtual-key revocation (`custom_routes`) |
| **Authorization & RBAC** | `admin` / `member` roles, strict team isolation, per-team model allowlists | **Fine-grained custom RBAC policies**: custom roles, attribute/path/tag/model policies, environment scoping (`before_auth`, `before_route`) |
| **Virtual Keys & Budgets** | `bfrost_` virtual keys, key rotation & revocation, request/token accounting & RPM rate limits | Org/department/project hierarchical budgets, multi-currency cost attribution, chargeback exports |
| **Audit & Request Logs** | Local file-locked, `fsync`-durable audit logs (`/api/governance/audit-logs`) and request logs | **Compliance Audit Export**: real-time SIEM/webhook shipping (Splunk, Datadog, OTLP, signed webhooks), tamper-evident hash chains, retention policies (`on_audit`) |
| **AI Safety & Guardrails** | Strict header sanitization, 16 MiB body enforcement | **Custom Request/Response Guardrails**: PII detection/redaction, prompt-injection blocking, content safety filters, external guardrail adapters (`before_forward`, `after_response`) |
| **State & High Availability** | Single-node atomic file-locked durable state (`--state DIR`) | **Multi-Node HA Clustering & Shared State**: PostgreSQL / distributed state backend, shared rate-limit counters, active-active session sync |
| **Admin Console** | Embedded zero-CDN dark-mode `/admin` console (`.textContent` only, WCAG AA) | Enterprise console extensions (SSO/SCIM config, License & Entitlements dashboard, Guardrail policies, SIEM sinks, Cluster status) via `custom_routes` |
| **Plugin SDK & Licensing** | Full Apache-2.0 plugin hook contract & Ed25519 license envelope verifier (`src/plugin.blood`) | Signed `.bflic` / `BLOODFROST_LICENSE` verification, first-party commercial plugins, commercial SLA & support |

---

## 3. Composition Model in Blood 0.0.28

### 3.1 Primary Model: Compile-Time Native Composition

Dynamic `.so` plugin loading (as used by Go gateways) introduces fragile compiler/runtime ABI coupling, fails on static/musl builds, and complicates security auditing. Blood compiles directly to native LLVM machine code with zero runtime dependencies, enabling a cleaner **compile-time composition model**:

1. `getbloodfrost/bloodfrost` exposes the `mini_proxy` package including `src/plugin.blood`, `pub service PluginHost default PluginHost.Noop`, and `pub fn run_with_plugins(cfg: GatewayConfig) -> u8`.
2. `getbloodfrost/bloodfrost-enterprise` includes the Apache-2.0 `bloodfrost` core as a pinned submodule/dependency, provides its own entry point (`src/enterprise_main.blood`), verifies `BLOODFROST_LICENSE` / `--license-file` against pinned Ed25519 release public keys, registers entitled enterprise plugins into `PluginPipeline` / `PluginHost` layers, and invokes `provide { PluginHost.Noop, EnterpriseHost.Layer, ... } { mini_proxy.run_with_plugins(cfg) }`.
3. The result is a **single static native binary** (`bloodfrost-enterprise`) with zero IPC overhead, zero dynamic linker risks, and full LLVM optimization across hook boundaries.

### 3.2 Future Customer-Authored Plugin Extensions

The exact same hook structs and decision enums (`HookRequest`, `RouteContext`, `ForwardContext`, `ResponseContext`, `AuditContext`, `HookDecision`) are designed to map cleanly to three future customer-extensibility transports without changing the core pipeline:

- **Native C-ABI shared plugins:** Blood supports `--emit cdylib` and `@derive(abi.C)` for in-process customer extensions.
- **Sandboxed WASM32 plugins:** Blood targets `wasm32-unknown-unknown` / `wasm32-wasip1` for memory-isolated untrusted transforms.
- **Out-of-process HTTP webhooks:** External guardrail or policy engines (e.g., OPA, Presidio, Lakera) invoked by a built-in Enterprise webhook adapter plugin.

---

## 4. Plugin Hook Contract (`src/plugin.blood`)

### 4.1 Request Lifecycle & Unwinding Guarantee

```mermaid
flowchart TD
    Req["Incoming HTTP/1.1 Request"] --> BuiltinStatic{"Built-in static route?\n(/health, /v1/models, /admin, /)"}
    BuiltinStatic -->|Yes| StaticResp["Serve built-in OSS response"]
    BuiltinStatic -->|No| CustomCheck{"!is_reserved_oss_route\nand custom_routes match?"}
    CustomCheck -->|Yes| CustomResp["Return CustomRouteResponse"]
    CustomCheck -->|No| MgmtCheck{"/api/* route?"}
    MgmtCheck -->|Yes| OSSMgmt["OSS management_response"]
    MgmtCheck -->|No| V1Check{"POST /v1/chat/completions\nor /v1/embeddings?"}
    V1Check -->|No| NotFound["404 Not Found"]
    V1Check -->|Yes| FastPath{"plugins.is_empty()?"}
    FastPath -->|Yes - OSS O(1) fast path| OSSAuth["OSS gateway_access + forward"]
    FastPath -->|No| BeforeAuth["1. before_auth hooks\n(stage + priority order)"]
    BeforeAuth -->|Reject| ErrResp["JSON Error Response"]
    BeforeAuth -->|Pass| OSSAuth2["OSS gateway_access"]
    BeforeAuth -->|Authenticate| BeforeRoute["2. before_route hooks\n(upstream / model override)"]
    OSSAuth2 -->|Allowed| BeforeRoute
    OSSAuth2 -->|Denied| ErrResp
    BeforeRoute -->|Reject| ErrResp
    BeforeRoute -->|Pass / Override| BeforeFwd["3. before_forward hooks\n(record executed count N)"]
    BeforeFwd -->|Reject at k| UnwindReject["4. after_response hooks\n(reverse order: k-1 .. 0)"]
    UnwindReject --> ErrResp
    BeforeFwd -->|Continue / Modify| Upstream["Forward sanitized HTTP/1.1\nrequest to upstream"]
    Upstream --> AfterResp["4. after_response hooks\n(reverse order: N-1 .. 0)"]
    AfterResp --> Audit["5. on_audit hooks\n(fire-and-observe)"]
```

**Reverse-Order Unwinding Guarantee:** Every plugin whose `before_forward` hook executes is guaranteed a matching `after_response` invocation in **strict reverse execution order** (`executed - 1` down to `0`). If plugin `k` rejects the request in `before_forward`, unwinding runs `after_response` for plugins `k - 1` down to `0` (and plugin `k` itself if it ran) so state, concurrency leases, or telemetry spans are always released deterministically.

### 4.2 Ordering & Registration

Each `Plugin` declares:

```blood
@derive(Copy, Eq)
pub enum HookStage {
    PreBuiltin,
    PostBuiltin,
}
```

- `name: str` — unique plugin identifier (e.g., `"enterprise.sso.oidc"`). Duplicate registration returns `RegisterResult.DuplicateName`.
- `version: str` — semantic version string (e.g., `"1.0.0"`).
- `required_entitlement: str` — `""` for open-source/community plugins, or a commercial entitlement key (e.g., `"sso.oidc"`, `"guardrails"`). Registration fails closed with `RegisterResult.MissingEntitlement` if the pipeline's `EntitlementSet` does not contain the required entitlement.
- `stage: HookStage` — `PreBuiltin` runs before `PostBuiltin`.
- `priority: u64` — ascending numeric order within a stage (`0` runs before `100`); equal `(stage, priority)` preserves registration order.

### 4.3 Hook Signatures & Data Types

All hook fields on `Plugin` are optional Blood function pointers (`Option<fn(Input) -> Output>`), avoiding heap-allocated closure environments and keeping dispatch zero-allocation:

| Hook | Function Pointer Signature | Purpose |
|---|---|---|
| `before_auth` | `Option<fn(HookRequest) -> AuthDecision>` | Inspect headers/JWTs/SAML/mTLS before OSS `bfrost_` auth. Returns `.Pass`, `.Authenticate(AuthPrincipal)`, or `.Reject(HookRejection)`. |
| `before_route` | `Option<fn(RouteContext) -> RouteDecision>` | Override target `upstream` and/or `upstream_model`, or enforce custom RBAC/routing policies. Returns `.Pass`, `.Override(RouteOverride)`, or `.Reject(HookRejection)`. |
| `before_forward` | `Option<fn(ForwardContext) -> HookDecision>` | Inspect or transform outbound JSON request bodies (guardrails, PII redaction, prompt policy) immediately before forwarding. Returns `.Continue`, `.Modify(str)`, or `.Reject(HookRejection)`. |
| `after_response` | `Option<fn(ResponseContext) -> HookDecision>` | Inspect response status/streaming metadata (or non-streamed response body) in reverse execution order; release leases, emit metrics, or apply output guardrails. |
| `on_audit` | `Option<fn(AuditContext) -> AuditAction>` | Observe committed audit entries and return `.Observe` or `.Export { sink, payload }` for SIEM export, signed webhooks, or compliance pipelines. Runs after the change is durable and before the caller gets its response. Gateways sharing a state directory each deliver every entry, so remove duplicates by `id`. |
| `custom_routes` | `Option<fn(CustomRouteRequest) -> Option<CustomRouteResponse>>` | Serve plugin-owned HTTP endpoints (OIDC callbacks, SCIM `/scim/v2/*`, `/api/enterprise/*`). Returns `.Some(CustomRouteResponse)` or `.None` to fall through. |

For route-wide policy, compare `HookRequest.canonical_model` in `before_auth` and `RouteContext.canonical_model` in `before_route`. The gateway resolves these fields from the configured public route before invoking either hook. `HookRequest.model` and `RouteContext.requested_model` preserve the spelling the client sent. Use them for auditing or intentionally alias-specific behavior. Upstream overrides leave both identities unchanged. Update existing plugins that compare raw names before enabling aliases on a protected route.

### 4.4 Effectful Service Layer (`PluginHost`)

Because Blood tracks all host I/O explicitly through `needs { ... }`, `src/plugin.blood` also exports an effect-polymorphic `pub service PluginHost default PluginHost.Noop` covering the exact same six lifecycle operations (`before_auth`, `before_route`, `before_forward`, `after_response`, `on_audit`, `custom_routes`).

- **OSS default (`PluginHost.Noop`):** Pure, zero-allocation pass-through requiring zero host capabilities.
- **Enterprise I/O plugins:** Compose natively via Blood's left-to-right forwarding layers (`layer OidcPlugin.Layer: PluginHost needs { PluginHost, std.sys.Net, std.sys.Clock } { ... .. }`) inside a single `provide { PluginHost.Noop, OidcPlugin.Layer, ScimPlugin.Layer, SiemPlugin.Layer } { ... }` block, combining cleanly with the pure data-driven `PluginPipeline`.

### 4.5 Security & Streaming Invariants

1. **Reserved OSS Route Guard (`is_reserved_oss_route`):** `custom_routes` dispatch refuses to intercept core OSS paths (`/`, `/admin`, `/health`, `/v1/models`, `/v1/chat/completions`, `/v1/embeddings`, `/api/providers`, `/api/auth/bootstrap`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`, `/api/auth/change-password`) so plugins cannot silently shadow built-in authentication or gateway routes.
2. **Header Sanitization Preserved:** `before_forward` receives only the outbound JSON body and routing metadata — upstream HTTP forwarding in `forward.blood` continues to emit strictly `Host`, `Content-Type: application/json`, `Content-Length`, and `Connection: close`, stripping all untrusted client headers.
3. **Incremental SSE Streaming Preserved:** For streaming responses (`ResponseContext.streaming == true`), `forward.blood` streams bytes directly to the client without full-response buffering; `after_response` observes completion metadata (`status_code`, `streaming: true`, empty `body`) unless an enterprise plugin explicitly operates in buffered non-streaming mode.
4. **16 MiB Body Cap Enforced Upstream of Hooks:** `read_request` rejects oversized payloads with `413 Payload Too Large` before any plugin hook executes.

---

## 5. Signed License & Entitlement Capability Interface

### 5.1 Wire Format (`BLOODFROST_LICENSE` / `.bflic`)

Bloodfrost Enterprise licenses use a compact, self-contained, zero-dependency signed envelope:

```text
bflic1.<base64url_nopad(payload_json)>.<base64url_nopad(ed25519_sig_64b)>
```

- **Version Prefix:** `bflic1` (ASCII literal).
- **Signing Input:** Exact UTF-8 bytes of `"bflic1." + payload_b64` (binding the version prefix and exact encoded payload bytes to prevent canonicalization or downgrade attacks).
- **Signature Algorithm:** Ed25519 (`std.crypto.ed25519_verify_bytes`), 64 raw signature bytes encoded with `std.enc.Base64.UrlNoPad`.
- **Delivery:** Environment variable `BLOODFROST_LICENSE` (inline token) or `--license-file /etc/bloodfrost/license.bflic` (whitespace-trimmed UTF-8 file).

### 5.2 Payload Schema (`LicenseClaims`)

```json
{
  "version": 1,
  "license_id": "lic_01JEXAMPLE0000000000000000",
  "customer": "Acme Corp",
  "tier": "enterprise",
  "issued_at": 1766850000,
  "expires_at": 1798386000,
  "grace_secs": 604800,
  "max_nodes": 10,
  "features": [
    "sso.oidc",
    "sso.saml",
    "scim",
    "rbac.policy",
    "ha.cluster",
    "audit.siem",
    "guardrails"
  ]
}
```

### 5.3 Verification States (`LicenseStatus`)

| Status | Entitlements Granted? | Meaning |
|---|---|---|
| `Active` | Yes | Valid Ed25519 signature, `version == 1`, `issued_at <= now <= expires_at` |
| `GracePeriod` | Yes (with renewal warning) | Valid signature, `expires_at < now <= expires_at + grace_secs` |
| `Expired` | **No** (fail closed) | `now > expires_at + grace_secs`; enterprise plugins disabled, OSS core continues normally |
| `NotYetValid` | **No** (fail closed) | `now < issued_at` (clock skew or post-dated license) |
| `InvalidSignature` | **No** (fail closed) | Signature length != 64 or Ed25519 verification returned `.Invalid` |
| `Malformed` | **No** (fail closed) | Bad prefix, missing segments, invalid base64url, invalid UTF-8/JSON, or unsupported schema version |

### 5.4 Standard Enterprise Entitlement Keys

| Entitlement Key | Plugin Scope |
|---|---|
| `sso.oidc` | OpenID Connect SSO login, JWKS verification, claim-to-team mapping |
| `sso.saml` | SAML 2.0 Assertion Consumer Service & metadata endpoints |
| `scim` | SCIM 2.0 `/scim/v2/Users` & `/scim/v2/Groups` provisioning and offboarding |
| `rbac.policy` | Custom roles, attribute/model/tag RBAC rules |
| `ha.cluster` | Shared PostgreSQL/distributed state backend & cross-node rate limiting |
| `audit.siem` | Signed webhook / SIEM real-time audit log shipping |
| `guardrails` | Request/response PII redaction, prompt-injection detection, external safety adapters |

### 5.5 Key Pinning & Rotation

- **OSS repo (`getbloodfrost/bloodfrost`):** Contains zero signing or verification keys. Tests generate ephemeral keys via `std.crypto.ed25519_public` / `std.crypto.ed25519_sign_bytes`.
- **Enterprise repo (`getbloodfrost/bloodfrost-enterprise`):** Embeds a small `const` list of active Ed25519 release public keys (supporting seamless key rotation by trying current + previous active release keys) and exposes `GET /api/enterprise/license` (admin-only) reporting sanitized status, tier, customer, expiration, and active entitlements (never exposing raw license tokens in audit logs).

---

## 6. Enterprise Plugin Mapping

| Enterprise Plugin | Required Entitlement | Hooks Used | Notes |
|---|---|---|---|
| **License Status API** | `""` (always active in Enterprise builds) | `custom_routes` | `GET /api/enterprise/license` (admin-only status & entitlement introspection) |
| **OIDC SSO** | `"sso.oidc"` | `before_auth`, `custom_routes` | `/api/auth/oidc/login`, `/api/auth/oidc/callback`, JWT bearer validation & team sync |
| **SAML 2.0 SSO** | `"sso.saml"` | `before_auth`, `custom_routes` | `/api/auth/saml/metadata`, `/api/auth/saml/acs` |
| **SCIM 2.0 Provisioning** | `"scim"` | `custom_routes` | `/scim/v2/Users`, `/scim/v2/Groups` with bearer SCIM token auth & instant key revocation |
| **Custom RBAC Policy Engine** | `"rbac.policy"` | `before_auth`, `before_route`, `custom_routes` | Declarative policy evaluation per principal/team/model/environment |
| **HA Cluster & Shared State** | `"ha.cluster"` | `custom_routes` + enterprise state backend | Shared state adapter & `/api/enterprise/cluster/health` |
| **SIEM / Webhook Audit Export** | `"audit.siem"` | `on_audit`, `custom_routes` | Asynchronous/batched HMAC-signed webhook & SIEM sink delivery |
| **Request/Response Guardrails** | `"guardrails"` | `before_forward`, `after_response`, `custom_routes` | Built-in regex/PII/keyword scanners + external guardrail webhook adapters |

---

## 7. v1.0 Core Integration & Clean Separation

Bloodfrost v1.0 (`M1b–M10`) ships multi-upstream failover (`providers.blood`), live JSON + SSE token accounting & RPM rate limits (`usage.blood`), request logs, user lifecycle & key rotation (`auth.blood`), and the grouped `/admin` console v2 (`admin_ui.blood`):

- All plugin types, pipeline execution, reverse unwinding, reserved-route guards, `PluginHost` service, and Ed25519 `bflic1` license verification live in a single self-contained file: **`src/plugin.blood`**.
- `src/main.blood` wires `PluginHost` directly alongside v1.0's `configured_targets` failover list, `gateway_access_details`, `forward` (passing the real upstream HTTP status to `after_response`), and `record_request` — gated behind an O(1) `PluginHost.is_active()` fast path.
- `auth.blood`, `store.blood`, `forward.blood`, `providers.blood`, `usage.blood`, `config.blood`, and `admin_ui.blood` remain cleanly untouched by commercial plugin logic.

---

## 8. Private Enterprise Repo Starter Layout (`getbloodfrost/bloodfrost-enterprise`)

When `getbloodfrost/bloodfrost-enterprise` (private) is initialized, it will use the following clean layout:

```text
bloodfrost-enterprise/
├── LICENSE                         # Commercial Bloodfrost Enterprise License
├── README.md                       # Enterprise build, licensing, and deployment guide
├── AGENTS.md                       # Blood 0.0.28 + security + clean-room conventions
├── core/                           # Git submodule pinned to getbloodfrost/bloodfrost (Apache-2.0)
├── src/
│   ├── package.blood               # entry: "bloodfrost_enterprise.main"
│   ├── enterprise_main.blood       # CLI (--license-file / BLOODFROST_LICENSE) + plugin registration -> mini_proxy.run_with_plugins
│   ├── license.blood               # Pinned release Ed25519 public keys, .bflic loader, GET /api/enterprise/license
│   ├── plugins/
│   │   ├── guardrails.blood        # First starter plugin: request/response PII & prompt-policy guardrail (before_forward + after_response)
│   │   ├── oidc.blood              # Starter skeleton: OIDC discovery/callback & JWT claim mapping (before_auth + custom_routes)
│   │   ├── scim.blood              # Phase 2: SCIM 2.0 /scim/v2/{Users,Groups}
│   │   ├── rbac_policy.blood       # Phase 2: Fine-grained custom RBAC policies
│   │   ├── siem.blood              # Phase 3: HMAC-signed SIEM/webhook audit export (on_audit)
│   │   └── cluster.blood           # Phase 3: Multi-node HA shared state backend
│   └── tests/
│       └── enterprise_tests.blood  # License lifecycle, guardrail blocking/redaction, OIDC & entitlement gating tests
├── tools/
│   └── bflic-keygen/               # Offline Ed25519 license generator CLI (internal release tooling)
└── .github/
    └── workflows/
        └── ci.yml                  # Blood 0.0.28 check, zero-advice lint, test, release binary build
```
