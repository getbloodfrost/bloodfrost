import {
  TAG_RE,
  ARCH_LIST,
  assetFilename,
  githubAssetUrl,
  resolveLatestRelease,
  type ReleasePayload,
} from './_release';
import { extractReferrerHost, recordMetric } from './_metrics';

const SOURCES = new Set(['web', 'install_sh', 'direct']);
const ARCHES = new Set([...ARCH_LIST, 'checksums']);

type ResolveRelease = () => ReleasePayload | null | Promise<ReleasePayload | null>;
type RecordMetric = (event: string, dims: Record<string, unknown>) => unknown;

export interface DlDeps {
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

function sendError(request: Request, status: number, code: string): Response {
  return new Response(request.method === 'HEAD' ? null : JSON.stringify({ error: code }), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

async function releaseForTag(
  requestedTag: string | undefined,
  resolveRelease: ResolveRelease,
): Promise<{ tag: string; version: string } | null> {
  if (requestedTag && requestedTag !== 'latest') {
    const match = TAG_RE.exec(requestedTag);
    if (match) return { tag: requestedTag, version: match[1] };
    return null;
  }
  try {
    const release = await resolveRelease();
    if (release && typeof release.tag === 'string') {
      const match = TAG_RE.exec(release.tag);
      if (match && release.version === match[1]) return { tag: release.tag, version: match[1] };
    }
  } catch {
    // The handler returns 503 when neither GitHub nor a cache has a release.
  }
  return null;
}

export function createHandler(deps: DlDeps = {}): {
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

      const arch = queryValue(request, 'arch');
      if (typeof arch !== 'string' || !ARCHES.has(arch)) {
        return sendError(request, 400, 'invalid_arch');
      }
      const requestedTag = queryValue(request, 'tag');
      if (requestedTag !== undefined && requestedTag !== '' && requestedTag !== 'latest'
        && (typeof requestedTag !== 'string' || !TAG_RE.test(requestedTag))) {
        return sendError(request, 400, 'invalid_tag');
      }
      const sourceValue = queryValue(request, 'source');
      const source = sourceValue === undefined || sourceValue === '' ? 'direct' : sourceValue;
      if (typeof source !== 'string' || !SOURCES.has(source)) {
        return sendError(request, 400, 'invalid_source');
      }

      const release = await releaseForTag(requestedTag, resolveRelease);
      if (!release) return sendError(request, 503, 'upstream_unavailable');
      const filename = arch === 'checksums'
        ? 'SHA256SUMS.txt'
        : assetFilename(release.version, arch);
      if (request.method === 'GET') {
        try {
          await record(arch === 'checksums' ? 'checksum_download' : 'binary_download', {
            version: release.version,
            arch,
            source,
            ref_host: extractReferrerHost(header(request, 'referer')),
          });
        } catch { /* A metrics outage must not block a download redirect. */ }
      }

      return new Response(null, {
        status: 302,
        headers: {
          Location: githubAssetUrl(release.tag, filename),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    },
  };
}

export default createHandler();
