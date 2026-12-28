# Bloodfrost HTTP & SSE Benchmark Suite

`bench.py` is a stdlib-only Python 3 benchmark client for Bloodfrost and other
OpenAI-compatible gateways. It provides a deterministic local echo/SSE upstream,
bounded concurrent requests, latency and streaming metrics, and peak RSS
reporting. It does not install packages or require a model runtime.

## Run the tests

From the repository root:

```sh
python3 -m unittest benchmarks/test_bench.py
```

The tests use an OS-assigned loopback port and do not need Bloodfrost, a GPU, or
an API key. They cover JSON echo responses, Content-Length framing, chunked SSE,
fragmented SSE parsing, TTFT/token metrics, percentiles, and both report formats.

## Pure mock baseline

With no `--target-url`, the command starts an in-process mock upstream and
benchmarks it directly. `--mock` is an explicit alias for this mode. The mock
performs no model inference and adds no deliberate delay.

```sh
# Non-streaming HTTP baseline; JSON is the only stdout output.
python3 benchmarks/bench.py --mock --requests 100 --concurrency 4 --json

# SSE baseline, including time to first content token and concurrent streams.
python3 benchmarks/bench.py --mock --requests 100 --concurrency 4 --stream --json

# Human-readable Markdown is the default.
python3 benchmarks/bench.py --mock --requests 20 --concurrency 2
```

The request count is the **total** number of requests, not the count per worker.
Each request uses a new connection so connection setup is included in latency.
The payload is fixed (`temperature: 0`, `max_tokens: 16`, and a fixed prompt),
which makes the workload repeatable; wall-clock measurements naturally vary by
machine and load.

## Pure Bloodfrost overhead with a mock upstream

To measure the gateway rather than just the client/mock pair, run the mock as a
separate process and point Bloodfrost at it.

1. Start the standalone mock in one terminal:

   ```sh
   python3 benchmarks/bench.py --mock-serve --mock-port 18080
   ```

   It prints `Mock upstream listening on http://127.0.0.1:18080` to stderr. Stop
   it with Ctrl-C when finished. Port `0` (the default) asks the OS for a free
   port and prints the selected URL.

2. Build and start Bloodfrost in another terminal. Bloodfrost's legacy
   `--upstream` flag takes `host:port`, without an HTTP scheme:

   ```sh
   cd src
   TERM=dumb blood build --release -o /tmp/bloodfrost
   cd ..
   /tmp/bloodfrost \
     --listen 127.0.0.1:8081 \
     --upstream 127.0.0.1:18080 \
     --models bench=mock-model
   ```

   This stateless gateway configuration needs no account or virtual key. Record
   its PID for the optional memory measurement below.

3. Benchmark the gateway in a third terminal:

   ```sh
   python3 benchmarks/bench.py \
     --target-url http://127.0.0.1:8081 \
     --model bench \
     --requests 100 \
     --concurrency 4 \
     --json

   python3 benchmarks/bench.py \
     --target-url http://127.0.0.1:8081/v1 \
     --model bench \
     --requests 100 \
     --concurrency 4 \
     --stream \
     --json
   ```

   `--target-url` accepts an origin, a `/v1` base URL, or the full
   `/v1/chat/completions` endpoint. Add `--pid "$GATEWAY_PID"` to sample the
   gateway's RSS instead of the benchmark process's RSS. On Linux the sampler
   reads `/proc/<pid>/status` (`VmHWM`, with `VmRSS` as a fallback). On macOS,
   the default sampler uses `resource.getrusage`; a separately specified PID
   uses sampled `ps` RSS where procfs is unavailable.

The direct mock baseline and the gateway run answer different questions: the
first isolates client/mock overhead, while the second includes Bloodfrost's
routing, forwarding, and streaming work.

## Live upstream or live GPU benchmark

Set `BLOODFROST_API_KEY` in your environment through your normal secret-handling
workflow. The CLI also accepts `--api-key`, but environment-based input avoids
putting a token in shell history. The token is never included in either report.

Benchmark a running Bloodfrost gateway:

```sh
python3 benchmarks/bench.py \
  --target-url http://127.0.0.1:8081 \
  --model local/mistral \
  --requests 100 \
  --concurrency 4 \
  --stream \
  --json
```

Benchmark an OpenAI-compatible upstream directly (replace the example URL and
model with your own):

```sh
python3 benchmarks/bench.py \
  --target-url https://your-gateway.example/v1 \
  --api-key "$BLOODFROST_API_KEY" \
  --model your-model \
  --requests 100 \
  --concurrency 4 \
  --stream \
  --timeout 120 \
  --json
```

Omit `--stream` for a normal JSON chat-completion benchmark. Use a longer
`--timeout` for slow GPU generation. For a stateful Bloodfrost instance, use the
virtual key issued by that instance as the bearer token and choose one of its
allowed model aliases.

## Reports and metrics

Use `--json` for machine-readable output or `--output report.json` / `--output
report.md` to write a report to a file. JSON contains no timestamps, API keys,
or URL query strings. Markdown is intended for terminal and CI logs.

| Field | Meaning |
| --- | --- |
| `latency_ms` | End-to-end request latency, including connection setup and response-body consumption; reports min, mean, p50, p95, p99, and max in milliseconds. |
| `ttft_ms` | Time from request start to the first content-bearing SSE data event, with the same percentile summary. It is `null` for non-streaming runs. |
| `rps` | Completed attempts divided by benchmark wall time. `successful_rps` excludes failed requests. |
| `sse.events` | Non-`[DONE]` SSE data events received. |
| `sse.tokens` | Events containing content deltas (or plain data events), excluding role/usage-only events. |
| `sse.concurrent_streams` | Maximum worker count usable for this run; `sse.max_concurrent_streams` is the observed overlap. |
| `memory.peak_rss_bytes` / `memory.peak_rss_mb` | High-water RSS for the selected process, or the best available sampled value on platforms without a high-water API. |
| `errors` | Per-request failure messages; any failure makes the CLI exit with status 1 after printing the report. |

Percentiles use linear interpolation. Latency and TTFT summaries include
successful requests only; failed requests remain visible in the error counts
and error list. Run repeated trials with identical request count, concurrency,
model, prompt, and timeout before comparing gateways.

## One-for-one streaming TTFB matrix

From the repository root, use Linux, Python 3.10+, Go 1.20+ on `PATH` and the
release gateway. The Go standard library helper runs a separate mock process and
concurrent clients. Nothing loads a model or contacts an inference provider.

```sh
(cd src && TERM=dumb blood build --release -o /tmp/bloodfrost)
python3 -m benchmarks.ttfb --binary /tmp/bloodfrost --storage-dir /dev/shm > ram.json
python3 -m benchmarks.ttfb --binary /tmp/bloodfrost --storage-dir ./bench-data > disk.json

# A shorter comparison including an optional local Docker gateway
python3 -m benchmarks.ttfb --binary /tmp/bloodfrost --storage-dir /tmp \
  --requests 1000 --warmup 100 --concurrency 1 10 50 --bifrost-image maximhq/bifrost:latest
```

By default each concurrency level (1, 10, 50) runs 200 warmups and 14,000
measured attempts **per target**. The order is direct, Bloodfrost stateless,
Bloodfrost with a new virtual key, then optional Bifrost with a new virtual key.
Each gateway starts fresh for each level. The mock flushes a content event,
then emits a stop event, usage and `[DONE]` without an artificial delay.
Every attempt uses a new HTTP/1.1 TCP connection and the same streaming JSON
body. Workers start another request after finishing the previous one.
The helper defaults to `GOMAXPROCS=4` to reduce scheduler noise on large hosts.
Use the same value across runs.

* `ttfb_us` measures from before TCP dial until the first response byte, which
  can be a header byte. `total_us` ends after the complete body. Use the
  original `bench.py --stream` for first content token timing.
* Percentiles use successful streams only. `added_ttfb_us` subtracts the direct
  percentile at the same concurrency. These are differences of distributions.
  Small or negative values can result from scheduling and measurement noise.
* `rps` counts all attempts over wall time. HTTP 200 counts include broken
  streams. Errors include transport failures, non-200s, and incomplete streams.
  The command fails on errors or a mismatch between measured attempts and the
  mock's upstream request count. Warmups and setup are excluded.
* `post_burst_rss_bytes` samples Linux VmRSS roughly half a second after each
  burst for the target process (the mock for direct, container PID 1 for
  Bifrost). This is a point sample. It excludes child processes and page cache.
* A short burst can finish before the first background flush. Repeat with
  larger request counts to exercise sustained writes and compaction.
  Linux can track closed connections for minutes. When procfs exposes the
  conntrack counters, the runner budgets one connection per direct attempt
  and two per proxied attempt, leaving 10% free. It waits up to three minutes
  between bursts for space. Reduce request counts on busy hosts.
  Check the mount with `findmnt -T /tmp` or `findmnt -T ./bench-data`.
  Tmpfs measures memory-backed persistence. SSD and NVMe results also depend
  on filesystem, sync latency, caching and competing I/O.

The runner removes its temporary state directories, helper binary, processes
and optional container on exit. Docker keeps any downloaded image and Go keeps
its build cache. The optional target uses Linux host networking, binds to
loopback and mounts only the temporary Bifrost data directory. Use a trusted
image, preferably pinned by digest, with permission to write that directory.
Its [gateway settings](https://docs.getbifrost.ai/quickstart/gateway/setting-up)
and [configuration schema](https://www.getbifrost.ai/schema) can change across releases.
