# Semantic response caching

Semantic caching is optional. For repeated, low-risk questions with different wording, the gateway can reuse an answer from a similar prompt. Similarity can miss important differences such as negation, dates and quantities. Prefer exact matching where an incorrect answer would have consequences.

## Configure an embedding upstream

Use the name of an existing `openai_compat` or `openai` upstream. No public model route is needed for the embedder. This example uses a local model and an independently operated embedding endpoint. Replace both addresses and model names with your own.

```json
{
  "cache_max_entries": 128,
  "cache_ttl_secs": 300,
  "semantic_cache": {
    "upstream": "encoder",
    "model": "sentence-embedding",
    "threshold": 0.97
  },
  "upstreams": [
    {"name": "local", "addr": "127.0.0.1:8000"},
    {"name": "encoder", "addr": "https://embeddings.example.org", "api_key_env": "EMBEDDING_TOKEN"}
  ],
  "routes": [
    {"model": "chat", "targets": [{"upstream": "local", "model": "chat"}]}
  ]
}
```

Check the file with `bloodfrost --validate-config gateway.json`. Set the environment variable before launch. A missing configured embedding credential disables semantic lookups. Omit `semantic_cache` to disable semantic matching completely. The threshold is inclusive, greater than zero and at most one. Tune it with examples from your own data.

## Request handling

1. Normal access checks, key limits and route selection run first. By default, requests need `temperature: 0` or a client opt-in via `X-Bloodfrost-Cache: enable`. Setting `cache_default_enabled` also permits nonzero temperatures.
2. An exact cache hit returns immediately. On an eligible miss, Bloodfrost sends the text of one user message to the selected upstream's OpenAI-compatible embeddings endpoint. This can incur extra costs, which are outside the gateway's generation usage and budget counters. Configure only an embedder trusted to handle those prompts. The embedder receives its own credentials. Client headers, virtual keys and chat history are excluded.
3. The highest cosine similarity at or above the threshold wins. Candidates must share the same team, virtual key, canonical model, ordered targets, path and other JSON parameters. Only a response with one text assistant message and no tool or function calls enters the semantic index. A hit returns the original response body and `X-Bloodfrost-Cache: HIT`, and the gateway records a regular cache hit. Stateless deployments share a single access scope.
4. Embedding failures, malformed vectors and incompatible dimensions fall back to ordinary generation. Embedding calls use the upstream write timeout and a two-second connect/read deadline. No embedding network call holds the cache lock.

Use `X-Bloodfrost-Cache: exact` to skip semantic matching while retaining normal exact-cache eligibility. Use `Cache-Control: no-store` or `X-Bloodfrost-Cache: bypass` to bypass both caches. A generation response marked `no-store` is never cached. A `no-store` embedding response disables vector matching and indexing for that request.

## Scope and bounds

- Semantic matching follows the gateway's existing plain chat cache eligibility. Generation targets must use plain HTTP `openai_compat` without upstream credentials or a base path. The embedding endpoint may use HTTPS and a configured base path.
- Only non-streaming `/v1/chat/completions` requests with one user message containing string text qualify. The request size limit for semantic processing is 32 KiB and the text limit is 8 KiB. Multi-turn conversations, tool requests and multiple completions skip semantic matching.
- Responses and vectors share the in-process LRU and TTL. When semantic matching is enabled, configure 1 to 4,096 entries and a positive TTL. Embedding replies are bounded to 256 KiB and 4,096 components. A restart clears the cache. No external vector database is required.
- To verify against local HTTP fixtures, run `python3 scripts/test_semantic_cache.py --binary /tmp/bloodfrost` using a fresh release build.
