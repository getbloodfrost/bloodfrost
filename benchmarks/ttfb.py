"""One-for-one loopback SSE comparison. Run with python3 -m benchmarks.ttfb."""
import argparse
import contextlib
import http.client
import json
import os
from pathlib import Path
import secrets
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time

from benchmarks import bench


def summary(target, concurrency, burst, direct, rss):
    samples = burst["samples"]
    good = [row for row in samples if row[1]]

    def quantiles(column):
        values = [row[column] for row in good]
        return {f"p{q}": round(bench.percentile(values, q), 3) if values else None for q in (50, 95, 99)}

    first = quantiles(2)
    baseline = direct["ttfb_us"] if direct else first
    return dict(target=target, concurrency=concurrency, requests=len(samples),
                http_200=sum(row[0] == 200 for row in samples), errors=len(samples) - len(good),
                rps=round(len(samples) / burst["seconds"], 2), ttfb_us=first, total_us=quantiles(3),
                added_ttfb_us={q: round(t - baseline[q], 3) if t is not None and baseline[q] is not None
                               else None for q, t in first.items()}, post_burst_rss_bytes=rss)


@contextlib.contextmanager
def process(command, graceful=False):
    with subprocess.Popen(command, stdout=subprocess.PIPE, text=True) as proc:
        try:
            if not select.select([proc.stdout], [], [], 10)[0]:
                raise TimeoutError("listener did not start")
            address = proc.stdout.readline().strip()
            if not address:
                raise RuntimeError("listener failed to start")
            yield address, proc.pid
        finally:
            proc.terminate()
            try:
                code = proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise
            if graceful and code == -signal.SIGTERM:
                print("warning: binary exited on SIGTERM without draining", file=sys.stderr)
            elif graceful and code:
                raise RuntimeError(f"gateway failed to drain ({code})")


def api(address, path, body=None, token=""):
    client = http.client.HTTPConnection(address, timeout=5)
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        client.request("POST" if body else "GET", path, json.dumps(body) if body else None, headers)
        response = client.getresponse()
        if response.status not in (200, 201):
            raise RuntimeError(f"{path} returned {response.status}")
        return json.load(response)
    finally:
        client.close()


def issue_key(address):
    creds = dict(email="bench@example.test", password=secrets.token_hex(16))
    api(address, "/api/auth/bootstrap", creds)
    token = api(address, "/api/auth/login", creds)["token"]
    team = api(address, "/api/teams", dict(name="bench", allowed_models=["mock-model"]), token)
    return api(address, "/api/virtual-keys", dict(team_id=team["id"], name="bench"), token)["key"]


@contextlib.contextmanager
def bifrost(image, upstream, data):
    data.mkdir()
    provider = dict(keys=[dict(name="loopback", value="mock", models=["mock-model"], weight=1)],
                    network_config=dict(base_url="http://" + upstream, max_retries=0))
    token = "sk-bf-" + secrets.token_hex(24)
    vk = dict(id="benchmark", name="benchmark", value=token, is_active=True,
              provider_configs=[dict(provider="openai", allowed_models=["mock-model"], key_ids=["*"], weight=1)])
    (data / "config.json").write_text(json.dumps({"providers": {"openai": provider},
                                                 "governance": {"virtual_keys": [vk]}}))
    name = "bf-bench-" + secrets.token_hex(8)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    addr = f"127.0.0.1:{port}"
    try:
        subprocess.run(["docker", "run", "--rm", "-d", "--name", name, "--network", "host",
                        "-e", "APP_HOST=127.0.0.1", "-e", f"APP_PORT={port}",
                        "-v", f"{data}:/app/data", image], check=True, stdout=subprocess.DEVNULL)
        deadline = time.monotonic() + 30
        while True:
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=1):
                    break
            except OSError:
                if time.monotonic() > deadline:
                    raise TimeoutError("Bifrost did not start")
                time.sleep(0.1)
        pid = int(subprocess.check_output(["docker", "inspect", "-f", "{{.State.Pid}}", name]))
        yield addr, pid, token
    finally:
        subprocess.run(["docker", "rm", "-f", name], stdout=subprocess.DEVNULL)


def conntrack():
    root = Path("/proc/sys/net/netfilter")
    try:
        return tuple(int((root / f"nf_conntrack_{field}").read_text()) for field in ("count", "max"))
    except (OSError, ValueError):
        return None


def wait_for_capacity(connections):
    # Fresh TCP connections can remain tracked for minutes after close. Leave
    # room for unrelated host traffic and keep any pause outside the timer.
    deadline = time.monotonic() + 180
    warned = False
    while (table := conntrack()) is not None:
        used, maximum = table
        ceiling = maximum * 9 // 10
        if connections > ceiling:
            raise ValueError("use a smaller --requests or --warmup for this host's conntrack limit")
        if used + connections <= ceiling:
            return
        if time.monotonic() >= deadline:
            raise TimeoutError("insufficient conntrack headroom for the next burst")
        if not warned:
            print("Waiting for loopback connections to expire before the next burst", file=sys.stderr)
            warned = True
        time.sleep(2)


def run(args, temp, driver):
    rows = []
    with process([driver]) as (upstream, mock_pid):
        for c in args.concurrency:
            direct = None
            targets = ["direct", "bloodfrost-stateless", "bloodfrost-vk"]
            if args.bifrost_image:
                targets.append("bifrost")
            for target in targets:
                hops = 1 if target == "direct" else 2
                wait_for_capacity(hops * (args.warmup + args.requests) + 10)
                with contextlib.ExitStack() as stack:
                    addr, pid, token, path = upstream, mock_pid, "", "/v1/chat/completions"
                    if target == "bifrost":
                        addr, pid, token = stack.enter_context(bifrost(args.bifrost_image, upstream, temp / f"bifrost-{c}"))
                        path = "/openai" + path
                    elif target != "direct":
                        vk = target == "bloodfrost-vk"
                        cmd = [args.binary, "--upstream", upstream, "--models", "mock-model"]
                        if vk:
                            cmd.extend(["--state", temp / f"state-{c}"])
                        port, pid = stack.enter_context(process(cmd, graceful=vk))
                        addr = "127.0.0.1:" + port
                        if vk:
                            token = issue_key(addr)

                    def burst(n):
                        return json.loads(subprocess.check_output(
                            [driver, "-addr", addr, "-path", path, "-n", str(n), "-c", str(c)],
                            env=dict(os.environ, BENCH_TOKEN=token)))

                    if args.warmup and any(not row[1] for row in burst(args.warmup)["samples"]):
                        raise RuntimeError(f"{target} failed warmup")
                    before = api(upstream, "/count")
                    measured = burst(args.requests)
                    received = api(upstream, "/count") - before
                    time.sleep(0.5)
                    rss = bench._proc_rss(pid)
                    row = summary(target, c, measured, direct, rss[0] if rss else None)
                    row["upstream_requests"] = received
                    if target == "direct":
                        direct = row
                    rows.append(row)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--storage-dir", type=Path, required=True)
    parser.add_argument("--concurrency", nargs="+", type=bench._positive_int, default=[1, 10, 50])
    parser.add_argument("--requests", type=bench._positive_int, default=14000)
    parser.add_argument("--warmup", type=int, default=200)
    parser.add_argument("--bifrost-image", nargs="?", const="maximhq/bifrost:latest")
    args = parser.parse_args()
    args.binary = args.binary.resolve(strict=True)
    os.environ.setdefault("GOMAXPROCS", "4")
    if args.warmup < 0 or len(set(args.concurrency)) != len(args.concurrency):
        parser.error("use nonnegative warmup and unique concurrency levels")
    args.storage_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.storage_dir.resolve()) as data, tempfile.TemporaryDirectory() as build:
        driver = Path(build) / "stream"
        subprocess.run(["go", "build", "-o", driver, Path(__file__).with_name("stream.go")], check=True)
        rows = run(args, Path(data), driver)
    print(json.dumps(rows, indent=2))
    return int(any(row["errors"] or row["upstream_requests"] != row["requests"] for row in rows))


if __name__ == "__main__":
    def interrupted(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupted)
    raise SystemExit(main())
