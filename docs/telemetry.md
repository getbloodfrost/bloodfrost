# Inference telemetry

By default, the gateway exports nothing. Add either or both destinations to the top-level gateway configuration. This example uses local receivers.

```json
{
  "telemetry": {
    "otlp_endpoint": "http://127.0.0.1:4318",
    "clickhouse_endpoint": "http://127.0.0.1:8123"
  }
}
```

For remote receivers use HTTPS. Optional `otlp_token_env` and `clickhouse_token_env` name environment variables containing a bearer token. `--validate-config` checks the configuration structure offline. The gateway resolves these environment variables at startup. A named token must exist and contain 1–8,192 printable non-space ASCII bytes. The gateway strips trailing CR and LF bytes at startup. If a token is missing or invalid, startup diagnostics identify the field and variable without printing the token. The gateway rejects URL credentials, queries and fragments. Use a receiver or reverse proxy that supports bearer authentication when configuring these options.

## OpenTelemetry

Set an OTLP/HTTP base URL. Bloodfrost appends `/v1/traces` and `/v1/metrics` and sends OTLP JSON. Each completed inference request creates one server span covering all upstream attempts. It identifies the canonical public model, provider, outcome and reported or estimated token counts. Delta counters track requests, input tokens, output tokens and cost in micro-USD. They are aggregated per batch.

### Join a caller's trace

With OTLP enabled, send one W3C `traceparent` header on the inference request. For example, a caller using the following header will see Bloodfrost's new span in trace `4bf92f3577b34da6a3ce929d0e0e4736` under parent span `00f067aa0ba902b7`.

```http
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
```

Bloodfrost preserves the sampled flag and exports spans for both sampled and unsampled requests. Missing, invalid, comma-joined or repeated headers start independent traces. Caller-provided IDs are for correlation only. Strip the header at your reverse proxy if callers must not choose trace IDs.

The gateway sends no tracing headers to providers. Trace IDs and parent IDs stay out of ClickHouse rows and metrics. The exporter discards `tracestate` and `baggage`.

## ClickHouse

Create a table in the receiver's default database before enabling the destination. Use an account with insert permission on this table.

```sql
CREATE TABLE bloodfrost_logs (
    end_ns UInt64,
    model String,
    provider String,
    outcome String,
    prompt_tokens UInt64,
    completion_tokens UInt64,
    cost_microusd UInt64,
    latency_ms UInt64,
    cache_hit Bool
) ENGINE = MergeTree ORDER BY (model, end_ns)
```

The HTTP exporter uses `INSERT INTO bloodfrost_logs FORMAT JSONEachRow`. Console queries continue to use the configured local or SQL store.

## Delivery and privacy

No prompts, bodies, session IDs, virtual keys, email addresses, raw client headers or team names are included. Model and provider names can still be sensitive. These exports cover forwarded inference, including cache hits. Pre-admission errors and management, audit and MCP activity are outside this stream.

A worker drains the process-local queue at roughly 250 ms intervals. It holds up to 1,024 pending events. Overlong labels and overflows increment `bloodfrost_export_dropped_total`. Transport failures and non-2xx responses increment `bloodfrost_export_failures_total`. Export is best effort. A batch has no persistent retry journal, and a 2xx reply does not guarantee every event was accepted. Use gateway state for budget enforcement.
