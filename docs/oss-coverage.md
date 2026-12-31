# Self-hosted gateway coverage

Use the [Bifrost OSS feature index](https://docs.getbifrost.ai/_llms/oss.txt) and [OSS API description](https://docs.getbifrost.ai/openapi/openapi-oss.json) to check the edition boundary. This is a functional comparison. The gateways have different configuration formats, SDKs and management APIs. A route with the same name does not imply the same provider coverage.

## Available in Bloodfrost OSS

| Workflow | How to use it | Release check in `scripts/` |
| --- | --- | --- |
| Route an application across upstreams | [Rules, weights, fallback, session affinity, credential pools, RPM and required headers](routing-rules.md) | `test_routing_rules.py`, `test_credential_pools.py` |
| Find models on an upstream | [Admin-only catalog search](discovery.md) | `test_discovery.py`, `discovery_browser_test.py` |
| Track and control team spend | [Rolling and UTC calendar limits for keys, teams and parents, including imports](limits.md). Edit limits in Teams and Virtual Keys. | `test_limits.py`, `test_import_windows.py`, `test_quota.py`, `passkey_browser_test.py` |
| Compare keys and teams beyond 25,000 requests | [Filtered time series, aliases and grouped analytics](console-v2-api.md) | `test_analytics_window.py`, `test_analytics_scale.py` |
| Reuse local chat responses | [Exact and semantic caching](semantic-cache.md) | `test_semantic_cache.py` |
| Inspect inference outside the console | [Prometheus, OTLP with incoming trace context and ClickHouse delivery](telemetry.md) | `test_oss_endpoints.py` |
| Publish and roll back team prompts | [Versioned team prompt library](prompts.md) | `test_prompts.py`, `test_deployments.py`, `prompt_browser_test.py` |
| Share tools, prompts and resources | [MCP HTTP gateway and caller scopes](mcp-catalog.md) | `test_mcp_catalog.py` |
| Run a single gateway on Kubernetes | [Helm chart and existing Secrets](../charts/bloodfrost/README.md) | `test_helm.py` |
| Use multiple gateways from the terminal | [Optional Python CLI](cli.md) | `test_ctl.py` |
| Manage users, passkeys, invites, audit logs, tokens and model access | [Console API](console-v2-api.md) | `integration_test.py`, `passkey_browser_test.py` |

## Inference compatibility

`GET /v1/models` lists public model names. Use `POST` with a JSON body containing `model`. A stateful gateway accepts virtual keys in `Authorization: Bearer`, `x-bf-vk`, `x-api-key`, `api-key` or `x-goog-api-key`. Configure upstream credentials separately.

- Chat Completions and Messages support OpenAI ↔ Anthropic translation and streaming. Embeddings use the selected upstream's compatible API.
- For Responses, Completions, Rerank, OCR, Decisions, Moderations, speech, image generation and JSON video creation, Bloodfrost rewrites the model and forwards the native JSON contract. See the [API paths](openapi.json). The upstream must implement the endpoint and accept JSON. Received binary and streaming bodies are relayed. Speech and image bytes are not normalized into another provider's schema.
- `/openai`, `/anthropic`, `/litellm`, `/langchain`, `/pydanticai`, `/typesafe` and `/cursor` accept these paths with or without the `/v1` segment. For example, `/openai/v1/responses` and `/openai/responses` both route to `/v1/responses`. Prefixes are path aliases only. They do not select a provider or change an API payload.
- Token estimates and model prices are designed for token-priced models. Per-image, per-second and other media-specific billing units need provider-specific accounting. Do not rely on estimates for invoice reconciliation.

## Open work against the OSS catalog

| Area | Remaining work |
| --- | --- |
| Inference | Multipart uploads for transcriptions, image edits and variations, native cross-provider media and Responses conversion, stored response operations, video lifecycle, files, batches, containers, asynchronous jobs, WebSocket Responses and Realtime |
| Provider coverage | Native cloud transports and identity for Bedrock, Vertex and SageMaker, additional vendor protocols, provider-specific SDK endpoints and broader provider/model catalogs |
| Routing and control | Runtime provider and credential CRUD, catalog pagination and datasheet editing, full expression rules, model routers, per-provider and per-model budgets, custom fiscal calendars |
| Observability | External log-query storage, outbound trace propagation, additional observability destinations and dashboards |
| MCP | STDIO, persistent streaming transports, OAuth and sessions, virtual MCP administration, OpenAPI-generated tools, resource subscriptions, multi-turn agent execution and MCP Apps |
| Extensions | Dynamic plugin loading and management, prompt evaluation, folders and multi-message templates, skill repositories, mock responses, automatic prompt caching and structured-output repair |
| Operations and clients | Agent Gateway and Relays, coding-agent launchers, a native SDK, broader deployment integrations and the rest of the upstream management surface |

The commercial boundary covers organization-wide identity provisioning and policy, coordinated multi-node enforcement, compliance workflows and managed operations. Keeping a capability on this list is not a decision to put it behind a license.

## Reproduce the release checks

Build the current console before building the gateway. Run these commands from the repository root with Bun and Blood 0.0.28 installed.

```sh
bun install --cwd web --frozen-lockfile
(cd web && bun test)
bun --cwd web run build
(cd src && export TERM=dumb && blood check && blood --json lint && blood --json lint --dead && blood test && blood build --release -o /tmp/bloodfrost)
python3 scripts/integration_test.py --binary /tmp/bloodfrost
python3 scripts/test_analytics_window.py /tmp/bloodfrost
python3 scripts/test_analytics_scale.py /tmp/bloodfrost
python3 scripts/test_oss_endpoints.py /tmp/bloodfrost
for suite in limits import_windows routing_rules credential_pools semantic_cache mcp_catalog ctl prompts quota deployments discovery
do
  python3 "scripts/test_${suite}.py" --binary /tmp/bloodfrost || exit 1
done
```

These tests use disposable state and local HTTP services. The analytics scale check creates a million SQLite rows. For the embedded console, install Chromium and use the Python Playwright package. For the Kubernetes package, install Helm 3 and PyYAML. These are development tools. The gateway binary runs independently.

```sh
python3 scripts/passkey_browser_test.py --binary /tmp/bloodfrost
python3 scripts/prompt_browser_test.py --binary /tmp/bloodfrost
python3 scripts/discovery_browser_test.py --binary /tmp/bloodfrost
python3 scripts/test_helm.py --binary /tmp/bloodfrost
```

The Helm check renders both new and existing storage claims and exercises the container arguments against a local gateway process. Verify storage permissions, cluster networking and vendor credentials on the intended deployment separately.
