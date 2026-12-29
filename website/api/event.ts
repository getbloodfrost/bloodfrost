import { recordMetric } from './_metrics';

const TARGETS = new Set(['install_sh', 'shell', 'docker', 'source']);
const PAGES = new Set(['/', '/downloads/', '/docs/']);
const ALLOWED_ORIGINS = new Set([
  'https://www.bloodfrost.ai',
  'https://bloodfrost.ai',
  'http://localhost',
  'http://127.0.0.1',
]);
const BODY_LIMIT = 512;

type RecordMetric = (event: string, dims: Record<string, unknown>) => unknown;

export interface EventDeps {
  recordMetric?: RecordMetric;
}

class BodyError extends Error {
  statusCode: number;

  constructor(statusCode: number) {
    super('invalid request body');
    this.statusCode = statusCode;
  }
}

function bodyError(statusCode: number): BodyError {
  return new BodyError(statusCode);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function header(request: Request, name: string): string | undefined {
  return request.headers.get(name) ?? undefined;
}

function allowedOrigin(origin: unknown): boolean {
  if (typeof origin !== 'string') return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  return /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/.test(origin);
}

function sameOrigin(request: Request): boolean {
  const fetchSite = header(request, 'sec-fetch-site');
  if (fetchSite !== undefined && fetchSite !== 'same-origin') return false;
  const origin = header(request, 'origin');
  return origin === undefined || allowedOrigin(origin);
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentLengthHeader = request.headers.get('content-length');
  const contentLength = contentLengthHeader === null ? Number.NaN : Number(contentLengthHeader);
  if (Number.isFinite(contentLength) && contentLength > BODY_LIMIT) throw bodyError(413);

  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        size += chunk.byteLength;
        if (size > BODY_LIMIT) {
          try {
            await reader.cancel();
          } catch {
            // The size error below is the response that matters to the client.
          }
          throw bodyError(413);
        }
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof BodyError) throw error;
      throw bodyError(400);
    } finally {
      reader.releaseLock();
    }
  }

  const raw = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw)) as unknown;
  } catch (error) {
    if (error instanceof BodyError) throw error;
    throw bodyError(400);
  }
  if (!isRecord(parsed) || Array.isArray(parsed)) throw bodyError(400);
  return parsed;
}

function sendError(statusCode: number): Response {
  return new Response(null, { status: statusCode, headers: { 'Cache-Control': 'no-store' } });
}

export function createHandler(deps: EventDeps = {}): {
  fetch(request: Request): Promise<Response>;
} {
  const dependencies = deps || {};
  const record = dependencies.recordMetric || recordMetric;

  return {
    fetch: async (request: Request): Promise<Response> => {
      if (request.method !== 'POST') {
        return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      }
      if (!sameOrigin(request)) return sendError(403);

      let payload: Record<string, unknown>;
      try {
        payload = await readJsonBody(request);
      } catch (error) {
        return sendError(error instanceof BodyError ? error.statusCode : 400);
      }
      const keys = Object.keys(payload);
      let page = payload.page;
      if (typeof page === 'string' && page.startsWith('/') && page !== '/' && !page.endsWith('/')) {
        page += '/';
      }
      const target = payload.target;
      if (keys.some((key) => !['event', 'target', 'page'].includes(key))
        || payload.event !== 'copy_snippet'
        || typeof target !== 'string' || !TARGETS.has(target)
        || typeof page !== 'string' || !PAGES.has(page)) {
        return sendError(400);
      }

      try {
        await record('copy_snippet', { target, page });
      } catch { /* Copy tracking is best-effort and must not fail the request. */ }
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    },
  };
}

export default createHandler();
