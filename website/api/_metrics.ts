declare const process: { env: Record<string, string | undefined> };

export type Env = Record<string, string | undefined>;
export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export interface RedisConfig {
  url: string;
  token: string;
}

export type MetricNow = number | string | Date | (() => number | string | Date);

export interface MetricsOptions {
  fetchImpl?: FetchImpl;
  env?: Env;
  now?: MetricNow;
  timeoutMs?: number;
}

export interface MetricsSummary {
  configured: boolean;
  days: string[];
  totals: Record<string, number>;
}

const DIMENSION_NAMES = {
  version: 'version',
  arch: 'arch',
  runtime: 'runtime',
  source: 'source',
  target: 'target',
  page: 'page',
  ref_host: 'ref',
} as const;

type DimensionKey = keyof typeof DIMENSION_NAMES;

const DIMENSION_LIMITS: Record<DimensionKey, number> = {
  version: 32,
  arch: 32,
  runtime: 16,
  source: 32,
  target: 32,
  page: 64,
  ref_host: 64,
};

export const METRICS_TTL_SECONDS = 7776000;
const PRIVATE_HOST_SUFFIXES = [
  '.local',
  '.internal',
  '.lan',
  '.home',
  '.arpa',
  '.localhost',
  '.localdomain',
  '.corp',
  '.intranet',
  '.test',
  '.invalid',
  '.example',
];

type RedisCommand = Array<string | number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function sanitizeToken(val: unknown, maxLen = 64): string {
  if (val === undefined || val === null) return '';
  const parsedLimit = Number(maxLen);
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
    ? Math.min(1024, Math.floor(parsedLimit))
    : 64;
  const token = String(val)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return token.slice(0, limit);
}

export function parseGatewayUserAgent(ua: unknown): {
  version: string;
  arch: string;
  runtime: string;
} | null {
  if (typeof ua !== 'string') return null;
  const match = /^bloodfrost\/([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\s+\((linux-x86_64|linux-arm64|macos-arm64|unknown);\s*(docker|binary)\)$/.exec(ua);
  if (!match) return null;
  return {
    version: match[1].slice(0, DIMENSION_LIMITS.version),
    arch: match[2],
    runtime: match[3],
  };
}

export function extractReferrerHost(referer: unknown): string {
  if (typeof referer !== 'string' || !referer.trim()) return '';
  let value = referer.trim();
  if (!/^https?:\/\//i.test(value)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(?:javascript|data|file|mailto):/i.test(value)) {
      return '';
    }
    value = `https://${value.replace(/^\/\//, '')}`;
  }
  let hostname: string;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    hostname = url.hostname.toLowerCase();
  } catch {
    return '';
  }
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  if (!hostname || hostname.includes(':') || hostname.includes('[') || hostname.includes(']')) return '';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return '';
  if (!hostname.includes('.')) return '';
  if (hostname === 'localhost' || PRIVATE_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return '';
  }
  if (!/^[a-z0-9.-]+$/.test(hostname)) return '';
  return hostname.slice(0, 64);
}

export function redisConfig(env: Env): RedisConfig | null {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return {
      url: String(env.UPSTASH_REDIS_REST_URL).replace(/\/+$/, ''),
      token: String(env.UPSTASH_REDIS_REST_TOKEN),
    };
  }
  if (env.KV_REST_API_URL && env.KV_REST_API_TOKEN) {
    return {
      url: String(env.KV_REST_API_URL).replace(/\/+$/, ''),
      token: String(env.KV_REST_API_TOKEN),
    };
  }
  return null;
}

function timeoutMs(opts: MetricsOptions): number {
  const value = Number(opts.timeoutMs);
  if (!Number.isFinite(value) || value <= 0) return 1500;
  return Math.min(1500, Math.max(1, Math.floor(value)));
}

async function fetchWithTimeout(
  fetchImpl: FetchImpl,
  url: string,
  options: RequestInit,
  limit: number,
): Promise<Response> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('metrics request timed out'));
    }, limit);
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => fetchImpl(url, { ...options, signal: controller.signal })),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function responseOk(res: Response | null | undefined): boolean {
  if (!res) return false;
  if (typeof res.ok === 'boolean' && !res.ok) return false;
  if (typeof res.status === 'number') return res.status >= 200 && res.status < 300;
  return true;
}

function dateKey(opts: MetricsOptions): string {
  const supplied = typeof opts.now === 'function' ? opts.now() : opts.now;
  const date = supplied === undefined
    ? new Date()
    : supplied instanceof Date
      ? new Date(supplied.getTime())
      : new Date(supplied);
  return (Number.isNaN(date.getTime()) ? new Date() : date).toISOString().slice(0, 10);
}

function sanitizedDimensions(dims: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!dims || typeof dims !== 'object') return result;
  const source = dims as Record<string, unknown>;
  for (const key of Object.keys(DIMENSION_NAMES) as DimensionKey[]) {
    const value = source[key];
    if (value === undefined || value === null) continue;
    let sanitized: string;
    if (key === 'ref_host') {
      sanitized = extractReferrerHost(value);
    } else if (key === 'page' && String(value) === '/') {
      sanitized = 'root';
    } else {
      sanitized = sanitizeToken(value, DIMENSION_LIMITS[key]);
    }
    if (sanitized) result[key] = sanitized;
  }
  return result;
}

async function postJson(
  fetchImpl: FetchImpl,
  url: string,
  options: RequestInit,
  limit: number,
): Promise<Response> {
  return fetchWithTimeout(fetchImpl, url, options, limit);
}

function pipelineRows(payload: unknown): unknown[] {
  const rows: unknown[] = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.result)
      ? payload.result
      : [payload];
  for (const row of rows) {
    if (isRecord(row) && row.error !== undefined && row.error !== null) {
      throw new Error(`metrics pipeline command failed: ${String(row.error)}`);
    }
  }
  if (isRecord(payload) && !Array.isArray(payload) && payload.error !== undefined && payload.error !== null) {
    throw new Error(`metrics pipeline command failed: ${String(payload.error)}`);
  }
  return rows.map((row) => isRecord(row) && !Array.isArray(row) && 'result' in row
    ? row.result
    : row);
}

async function postPipeline(
  fetchImpl: FetchImpl,
  config: RedisConfig,
  commands: RedisCommand[],
  limit: number,
): Promise<unknown> {
  const res = await postJson(fetchImpl, `${config.url}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
  }, limit);
  if (!responseOk(res)) throw new Error('metrics pipeline failed');
  const payload: unknown = await res.json();
  // Validate every command row before callers discard the row envelopes.
  pipelineRows(payload);
  return payload;
}

function hashEntries(hash: unknown): Array<[unknown, unknown]> {
  if (Array.isArray(hash)) {
    if (hash.length && Array.isArray(hash[0])) {
      return hash as Array<[unknown, unknown]>;
    }
    const entries: Array<[unknown, unknown]> = [];
    for (let i = 0; i + 1 < hash.length; i += 2) entries.push([hash[i], hash[i + 1]]);
    return entries;
  }
  if (isRecord(hash)) return Object.entries(hash);
  return [];
}

export async function recordMetric(
  event: unknown,
  dims: unknown,
  opts: MetricsOptions = {},
): Promise<{ sent: boolean }> {
  const options = opts && typeof opts === 'object' ? opts : {};
  try {
    const env = options.env || process.env;
    const redis = redisConfig(env);
    if (!redis) return { sent: false };
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') return { sent: false };
    const safeEvent = String(event).toLowerCase();
    if (!/^[a-z][a-z0-9_]*$/.test(safeEvent)) return { sent: false };
    const date = dateKey(options);
    const cleanDims = sanitizedDimensions(dims);
    const fields = (Object.keys(cleanDims) as DimensionKey[]).map(
      (key) => `${DIMENSION_NAMES[key]}:${cleanDims[key]}`,
    );
    const limit = timeoutMs(options);
    const key = `bf:metrics:${date}`;
    const commands: RedisCommand[] = [
      ['SADD', 'bf:metrics:days', date],
      ['HINCRBY', key, `${safeEvent}:total`, 1],
      ...fields.map((field): RedisCommand => ['HINCRBY', key, `${safeEvent}:${field}`, 1]),
      ['EXPIRE', key, METRICS_TTL_SECONDS],
    ];
    const res = await postJson(fetchImpl, `${redis.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${redis.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
    }, limit);
    if (!responseOk(res)) return { sent: false };
    if (typeof res.json === 'function') pipelineRows(await res.json());
    return { sent: true };
  } catch {
    return { sent: false };
  }
}

export async function readMetricsSummary(
  days: unknown,
  opts: MetricsOptions = {},
): Promise<MetricsSummary> {
  const options = opts && typeof opts === 'object' ? opts : {};
  const env = options.env || process.env;
  const redis = redisConfig(env);
  if (!redis) return { configured: false, days: [], totals: {} };
  const parsedDays = Number.parseInt(String(days), 10);
  const limit = Number.isFinite(parsedDays) ? Math.min(90, Math.max(1, parsedDays)) : 30;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable');

  const requestLimit = timeoutMs(options);
  const first = await postPipeline(fetchImpl, redis, [['SMEMBERS', 'bf:metrics:days']], requestLimit);
  const members = pipelineRows(first)[0];
  const dates = (Array.isArray(members) ? members : [])
    .filter((date): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort()
    .reverse()
    .slice(0, limit);
  if (!dates.length) return { configured: true, days: [], totals: {} };

  const hashes = await postPipeline(
    fetchImpl,
    redis,
    dates.map((date): RedisCommand => ['HGETALL', `bf:metrics:${date}`]),
    requestLimit,
  );
  const totals: Record<string, number> = {};
  for (const hash of pipelineRows(hashes)) {
    for (const [field, rawCount] of hashEntries(hash)) {
      if (typeof field !== 'string' || !/^[a-z][a-z0-9_]*:[a-z0-9_.-]+(?::[a-z0-9_.-]+)*$/.test(field)) {
        continue;
      }
      const count = Number(rawCount);
      if (!Number.isFinite(count)) continue;
      totals[field] = (totals[field] || 0) + count;
    }
  }
  return { configured: true, days: dates, totals };
}
