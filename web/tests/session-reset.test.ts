import { expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/query-core";
import { advanceSession, linkedSessionSignal, sessionGeneration } from "../src/lib/api";
import { resetSessionUIForClient } from "../src/lib/auth";
import { healthMutationOptions, queryKeys } from "../src/lib/queries";
import type { HealthCheck } from "../src/types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a health response from the previous session cannot populate the new cache", async () => {
  const client = new QueryClient();
  const response = deferred<Response>();
  const started = deferred<void>();
  const originalFetch = globalThis.fetch;
  let requestSignal: AbortSignal | null | undefined;

  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    requestSignal = init?.signal;
    started.resolve();
    return response.promise;
  }) as typeof fetch;

  try {
    const observer = new MutationObserver(client, healthMutationOptions(client));
    const mutation = observer.mutate("previous-upstream");
    await started.promise;
    const previousSignal = requestSignal;
    const previousGeneration = sessionGeneration();

    // Use the same client-side reset path as resetSessionUI(): advance the
    // generation, abort the old signal, and clear both caches.
    resetSessionUIForClient(client);
    client.setQueryData(queryKeys.health, { fresh: { name: "fresh" } });

    const staleCheck: HealthCheck = {
      name: "previous-upstream",
      status: "reachable",
      checked_at: 1,
      latency_ms: 1,
      check: "tcp",
    };
    response.resolve(new Response(JSON.stringify([staleCheck]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    await mutation;

    expect(previousGeneration).not.toBe(sessionGeneration());
    expect(previousSignal?.aborted).toBe(true);
    expect(client.getQueryData(queryKeys.health)).toEqual({ fresh: { name: "fresh" } });
  } finally {
    globalThis.fetch = originalFetch;
    client.clear();
  }
});

test("caller-owned signals abort when the session resets", () => {
  const caller = new AbortController();
  const linked = linkedSessionSignal(caller.signal);
  expect(linked.aborted).toBe(false);
  advanceSession();
  expect(linked.aborted).toBe(true);
  expect(caller.signal.aborted).toBe(false);

  const callerOnly = new AbortController();
  const second = linkedSessionSignal(callerOnly.signal);
  callerOnly.abort();
  expect(second.aborted).toBe(true);
});
