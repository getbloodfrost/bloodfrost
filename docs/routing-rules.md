# Routing and provider presets

Set a route's default targets, then add ordered rules for requests that need different upstreams. All siblings of a model alias use the same policy and price. An unmatched request uses the default target list.

## Example

```json
{
  "required_headers": ["X-Request-Id"],
  "upstreams": [
    {"name": "a", "addr": "127.0.0.1:9001", "rpm_limit": 120},
    {"name": "b", "addr": "127.0.0.1:9002"},
    {"name": "local", "provider": "ollama"}
  ],
  "routes": [{
    "model": "chat",
    "aliases": ["fast"],
    "targets": [
      {"upstream": "a", "model": "chat-a", "weight": 3},
      {"upstream": "b", "model": "chat-b", "weight": 1},
      {"upstream": "local", "model": "chat-local"}
    ],
    "rules": [
      {
        "when": {"team_id": 7, "key_id": 21},
        "targets": [{"upstream": "local", "model": "chat-local"}]
      },
      {
        "when": {"header": "X-Region", "equals": "west", "stream": false},
        "targets": [{"upstream": "b", "model": "chat-b"}]
      }
    ]
  }]
}
```

Check the file with `bloodfrost --validate-config gateway.json`. To send a request through a stateless gateway using the example configuration, run

```sh
curl -sS http://127.0.0.1:8081/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'X-Request-Id: example-1' -H 'X-Region: west' \
  -d '{"model":"fast","messages":[{"role":"user","content":"Hello"}]}'
```

Use the gateway's actual listen port. For a stateful gateway also pass the virtual key in the authorization header.

## Selection

1. Each name in the optional global `required_headers` array must occur exactly once with a nonempty value. Missing, empty or repeated values return HTTP 400 with `missing_required_header`. The requirement applies to inference, Playground requests and MCP. A reverse proxy can supply these headers when clients such as the embedded Playground cannot. No client header is copied to the provider.
2. The gateway checks the model's existing grants and budgets in stateful mode. Rule conditions use authenticated team and key IDs. A client cannot supply an ID through a header to override these facts.
3. Rules run in array order. The first matching rule replaces the **entire** target list, including any fallbacks. Each `when` object must contain at least one condition. All its conditions must match.
4. If all weights are absent or zero, the gateway tries each target in order. Otherwise each positive integer weight gives that target a proportionate chance of being first. The example sends approximately 75% of default traffic to `a` and 25% to `b`. On a retryable failure, the remaining targets are tried once each in their original order, including zero-weight targets. The sum of the weights must fit an unsigned 64-bit integer.

| Condition | Match |
| --- | --- |
| `team_id`, `key_id` | Exact positive IDs, available in stateful mode. Omitted or zero fields impose no constraint. |
| `path` | Exact supported inference endpoint, such as `/v1/embeddings`. Playground uses `/v1/chat/completions`. |
| `stream` | A JSON boolean. Omitting it allows both streaming and non-streaming requests. |
| `min_body_bytes`, `max_body_bytes` | Inclusive byte bounds on the client JSON payload before translation, after extracting the Playground request. Zero disables a bound. |
| `header`, `equals` | Exactly one nonempty value under a case-insensitive header name. `equals` optionally checks a case-sensitive value after trimming whitespace. |

Treat routing headers as client hints. Use verified IDs for access decisions. Rules and values are visible to authenticated global administrators in `/api/providers` and omitted from public and member route details. Keep secrets out of routing conditions. Authorization, cookie and API-key headers are excluded. Existing plugin hooks can still override the selected primary upstream.

## Per-upstream limits

Set `upstreams[].rpm_limit` to a positive integer to cap inference attempts across all models, routes, teams and keys using that upstream name. Omit it or use zero for unlimited traffic. Each fixed 60-second window starts on its first attempt. The counter belongs to one gateway process and resets on restart. Separate replicas and separately named upstreams have independent counters, even if they use the same credentials.

The gateway checks the limit immediately before an attempt. A connection error or failed upstream response consumes one slot. Cache hits, unused fallbacks and skipped targets consume none. When a target is full, the gateway tries the next configured target. If every matching target is full, the gateway responds with HTTP 429 and error type `upstream_rate_limited`. If an attempted upstream fails and all remaining targets are full, the request fails with HTTP 502. These limits are separate from existing team and virtual-key admission checks.

## Provider presets

Set `provider` and `api_key_env` on an upstream to use a hosted provider with its default origin. For example, `{"name":"inference","provider":"groq","api_key_env":"GROQ_API_KEY"}` reads an operator-supplied key at startup. Choose a model served by that account in `targets[].model`. For local Ollama no key is required by default.

These profiles use the OpenAI-compatible API and bearer authentication. They do not translate vendor-specific native endpoints, negotiate model capabilities or enable operations the upstream lacks. Anthropic Messages requests use the gateway's existing Messages-to-Chat translation. Check the provider's support for streaming, embeddings and other operations before adding a route.

| Profile | Default Chat Completions endpoint | Public reference |
| --- | --- | --- |
| `groq` | `https://api.groq.com/openai/v1/chat/completions` | [Groq](https://console.groq.com/docs/openai) |
| `together` | `https://api.together.ai/v1/chat/completions` | [Together AI](https://docs.together.ai/docs/administration/api-keys) |
| `mistral` | `https://api.mistral.ai/openai/v1/chat/completions` | [Mistral](https://docs.mistral.ai/inference/conversations/chat-completion) |
| `deepseek` | `https://api.deepseek.com/chat/completions` | [DeepSeek](https://api-docs.deepseek.com/) |
| `xai` | `https://api.grok.com/v1/chat/completions` | [Grok](https://docs.grok.com/developers/model-capabilities/text/comparison) |
| `cerebras` | `https://api.cerebras.ai/v1/chat/completions` | [Cerebras](https://inference-docs.cerebras.ai/api-reference/authentication) |
| `fireworks` | `https://api.fireworks.ai/inference/v1/chat/completions` | [Fireworks](https://docs.fireworks.ai/tools-sdks/openai-compatibility) |
| `perplexity` | `https://api.perplexity.ai/chat/completions` | [Perplexity Sonar](https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/overview) |
| `ollama` | `http://127.0.0.1:11434/v1/chat/completions` | [Ollama](https://docs.ollama.com/api/openai-compatibility) |

An explicit `addr` selects a different origin. A nonempty `base_path` overrides the path in that address. A base ending in `/v1` is joined without doubling `/v1`. Groq, Mistral and Fireworks only add their vendor prefix on the default host. Mistral uses the OpenAI prefix for Chat Completions only. Its [OCR endpoint](https://docs.mistral.ai/api/endpoint/ocr) stays at `/v1/ocr`. [Perplexity](https://docs.perplexity.ai/docs/getting-started/overview) uses unversioned Chat Completions and keeps `/v1` for Responses, embeddings and decisions. DeepSeek removes `/v1` when the base path is empty. To use a versioned gateway in front of DeepSeek, set `base_path` to `/v1`.

## Session affinity

Pass a single nonempty `x-bf-session-id` of up to 255 bytes to prefer the upstream and model that last served this conversation. The gateway hashes the ID with the authenticated team and key, canonical model and API path. Do not send a login session or credential as this ID. Stateless clients share an identity. A current rule must still offer the target, and provider limits and fallback still apply. The session header never goes upstream.

After a successful upstream response, a process-local binding lasts an hour by default. Change it with `x-bf-session-ttl` in seconds or a whole number followed by `s`, `m`, `h`, `d` or `w`, up to one year. An invalid duration disables affinity for that request. Use `x-bf-session-affinity: off` to skip both lookup and update. Cache hits do not renew bindings. Each process holds at most 4,096 bindings, replacing the earliest expiry when full. Concurrent first requests may select different targets. Plugin-overridden forwarding bypasses the binding table.

## Credential pools

Set `credentials` on an upstream to distribute inference attempts across accounts. Each entry names a distinct environment variable. Configure those variables through your secret manager. A single-key upstream can continue using `api_key_env` directly.

```json
{
  "upstreams": [{
    "name": "hosted",
    "provider": "openai",
    "rpm_limit": 90,
    "credentials": [
      {"api_key_env": "PRIMARY_TOKEN", "weight": 2, "rpm_limit": 60, "models": ["gpt-4o-mini"]},
      {"api_key_env": "SECONDARY_TOKEN", "weight": 1, "rpm_limit": 40}
    ]
  }],
  "routes": [{
    "model": "fast",
    "targets": [{"upstream": "hosted", "model": "gpt-4o-mini"}]
  }]
}
```

The example normally selects the first credential twice and the second once. One process shares the rotation position and per-credential RPM counters across all routes using this upstream. The gateway skips ineligible or exhausted entries, then tries the next configured target if none can serve the request. An attempted request uses one upstream slot and one credential slot even on failure. Session affinity pins an upstream and model only.

If a pooled account returns HTTP 429 before any response reaches the client, the gateway pauses that credential for 30 seconds across this process. It tries other eligible credentials once each for that target, then follows configured fallbacks. Each attempt counts toward both RPM limits. An exhausted pool with no available fallback returns HTTP 429 and `upstream_rate_limited`. The cooldown is fixed and independent of provider retry headers. Requests already in flight can finish. Other provider failures follow the ordinary route policy. Authentication failures such as HTTP 401 return directly to the caller. Single-key upstreams continue to relay HTTP 429 directly.

- Use 1–64 entries. Each weight is an integer from 1 through 1,000, default 1. Each RPM limit defaults to zero for unlimited. Larger weights produce consecutive attempts.
- `models` matches the upstream model ID after alias resolution. An empty or omitted list accepts any model. Every configured target must have at least one eligible credential.
- Leave `api_key` and `api_key_env` off the parent upstream. Validation checks configuration structure. Startup also requires distinct, nonempty printable non-space ASCII tokens of at most 8,192 bytes. Trailing CR and LF bytes are stripped. A missing, invalid or duplicate value prevents startup. The diagnostic names the upstream and environment variable and omits the token.
- [Discovery](discovery.md) uses the first credential. Give that account list permission if needed. The Providers page displays the pool size to administrators. It never returns environment names or token values.
- Credentialed targets bypass response caching. Configure semantic-cache embeddings on a separate upstream without a pool.
