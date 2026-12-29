import { resolveLatestRelease, type ReleasePayload } from './_release';
import { parseGatewayUserAgent, recordMetric } from './_metrics';

const BROWSER_CACHE = 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600, stale-if-error=86400';

type ResolveRelease = () => ReleasePayload | null | Promise<ReleasePayload | null>;
type RecordMetric = (event: string, dims: Record<string, unknown>) => unknown;

export interface LatestReleaseDeps {
  resolveRelease?: ResolveRelease;
  recordMetric?: RecordMetric;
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

export function createHandler(deps: LatestReleaseDeps = {}): {
  fetch(request: Request): Promise<Response>;
} {
  const dependencies = deps || {};
  const resolveRelease = dependencies.resolveRelease || resolveLatestRelease;
  const record = dependencies.recordMetric || recordMetric;

  return {
    fetch: async (request: Request): Promise<Response> => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
      }

      const headers: Record<string, string> = {
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': 'application/json; charset=utf-8',
      };
      const parsedUa = parseGatewayUserAgent(header(request, 'user-agent'));
      const gateway = queryValue(request, 'client') === 'gateway' || parsedUa !== null;
      if (gateway) headers['Cache-Control'] = 'no-store';

      let payload: ReleasePayload | null;
      try {
        if (request.method === 'GET' && gateway) {
          // Start both operations before awaiting either one. Metrics failures are isolated.
          const releasePromise = (async () => resolveRelease())();
          const metricPromise = (async () => record('update_check', parsedUa || {
            version: 'unknown',
            arch: 'unknown',
            runtime: 'unknown',
          }))().catch(() => undefined);
          [payload] = await Promise.all([releasePromise, metricPromise]);
        } else {
          // Browser requests and HEAD never pay the metrics latency.
          payload = await resolveRelease();
        }
      } catch {
        headers['Cache-Control'] = 'no-store';
        return new Response(request.method === 'HEAD' ? null : JSON.stringify({ error: 'upstream_unavailable' }), {
          status: 503,
          headers,
        });
      }

      if (!payload) {
        headers['Cache-Control'] = 'no-store';
        return new Response(request.method === 'HEAD' ? null : JSON.stringify({ error: 'no_valid_release' }), {
          status: 503,
          headers,
        });
      }
      const responsePayload = {
        tag: payload.tag,
        version: payload.version,
        prerelease: Boolean(payload.prerelease),
        publishedAt: typeof payload.publishedAt === 'string' ? payload.publishedAt : '',
      };
      headers['Cache-Control'] = gateway ? 'no-store' : BROWSER_CACHE;
      return new Response(request.method === 'HEAD' ? null : JSON.stringify(responsePayload), {
        status: 200,
        headers,
      });
    },
  };
}

export default createHandler();
