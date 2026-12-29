import {
  readMetricsSummary,
  type Env,
  type MetricsOptions,
  type MetricsSummary,
} from './_metrics';

declare const process: { env: Record<string, string | undefined> };

type ReadSummary = (days: unknown, options: MetricsOptions) => MetricsSummary | Promise<MetricsSummary>;

export interface MetricsSummaryDeps {
  env?: Env;
  readSummary?: ReadSummary;
}

function queryValue(request: Request, name: string): string | undefined {
  try {
    const url = new URL(request.url);
    const value = Object.fromEntries(url.searchParams.entries())[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function header(request: Request, name: string): string | undefined {
  return request.headers.get(name) ?? undefined;
}

async function authorized(value: string | undefined, token: string): Promise<boolean> {
  if (typeof value !== 'string' || typeof token !== 'string' || !token) return false;
  // Fixed-size Web Crypto digests let us compare every request in constant time.
  const encoder = new TextEncoder();
  const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${token}`)));
  const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  if (actual.byteLength !== expected.byteLength) return false;
  let difference = 0;
  for (let i = 0; i < actual.byteLength; i += 1) {
    difference |= actual[i] ^ expected[i];
  }
  return difference === 0;
}

export function createHandler(deps: MetricsSummaryDeps = {}): {
  fetch(request: Request): Promise<Response>;
} {
  const dependencies = deps || {};
  const readSummary = dependencies.readSummary || readMetricsSummary;

  return {
    fetch: async (request: Request): Promise<Response> => {
      if (request.method !== 'GET') {
        return new Response(null, { status: 405, headers: { Allow: 'GET' } });
      }
      const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
      const env = dependencies.env || process.env;
      const token = env.METRICS_ADMIN_TOKEN;
      if (!token) return new Response(null, { status: 404, headers });
      if (!(await authorized(header(request, 'authorization'), String(token)))) {
        return new Response(null, { status: 401, headers });
      }

      try {
        const summary = await readSummary(queryValue(request, 'days'), { env });
        headers['Content-Type'] = 'application/json; charset=utf-8';
        return new Response(JSON.stringify(summary), { status: 200, headers });
      } catch {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        return new Response(JSON.stringify({ error: 'upstream_unavailable' }), { status: 503, headers });
      }
    },
  };
}

export default createHandler();
