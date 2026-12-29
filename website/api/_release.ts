import { redisConfig, type Env, type FetchImpl, type RedisConfig } from './_metrics';

declare const process: { env: Record<string, string | undefined> };

export const REPO_SLUG = 'getbloodfrost/bloodfrost';
export const TAG_RE = /^v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$/;
export const ARCH_LIST: readonly string[] = ['linux-x86_64', 'linux-arm64', 'macos-arm64'];
export const CACHE_TTL_MS = 10 * 60 * 1000;
export const STALE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const REDIS_CACHE_KEY = 'bf:cache:latest_release';
export const REDIS_CACHE_TTL_SECONDS = 600;

const LATEST_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
const LIST_URL = `https://api.github.com/repos/${REPO_SLUG}/releases?per_page=10`;
const GITHUB_HEADERS: Record<string, string> = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'bloodfrost-website-release-resolver',
};

export interface ReleasePayload {
  tag: string;
  version: string;
  prerelease: boolean;
  publishedAt: string;
}

export interface ValidatedRelease extends ReleasePayload {
  publishedMs: number;
}

export type CacheNow = number | string | Date | (() => number | string | Date);

export interface ResolveOptions {
  fetchImpl?: FetchImpl;
  env?: Env;
  now?: CacheNow;
}

interface NormalizedOptions {
  fetchImpl?: FetchImpl;
  env: Env;
  now?: CacheNow;
}

interface MemoryEntry {
  value: ReleasePayload | null;
  cachedAt: number;
}

type RedisCommand = Array<string | number>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// The process-local entry is deliberately separate from the shared Redis entry.
// A stale local entry is useful for 24 hours, but only while GitHub is failing.
let memoryCache: MemoryEntry | null = null;
let inflight: Promise<ReleasePayload | null> | null = null;
let cacheEpoch = 0;

export function validateRelease(item: unknown): ValidatedRelease | null {
  if (!isRecord(item) || item.draft || typeof item.tag_name !== 'string') return null;
  const match = TAG_RE.exec(item.tag_name);
  if (!match || !Array.isArray(item.assets)) return null;
  const version = match[1];
  const required = [
    'SHA256SUMS.txt',
    ...ARCH_LIST.map((arch) => `bloodfrost-${version}-${arch}.tar.gz`),
  ];
  const byName = new Map<string, Record<string, unknown>>();
  for (const asset of item.assets) {
    if (isRecord(asset) && typeof asset.name === 'string') byName.set(asset.name, asset);
  }
  for (const name of required) {
    const asset = byName.get(name);
    if (!asset || asset.state !== 'uploaded' || typeof asset.size !== 'number' || asset.size <= 0) {
      return null;
    }
  }
  const publishedRaw = typeof item.published_at === 'string' ? item.published_at : '';
  const publishedMs = Date.parse(publishedRaw);
  return {
    tag: item.tag_name,
    version,
    prerelease: Boolean(item.prerelease),
    publishedAt: Number.isFinite(publishedMs) ? publishedRaw.slice(0, 10) : '',
    publishedMs: Number.isFinite(publishedMs) ? publishedMs : 0,
  };
}

function normalizeReleasePayload(item: unknown): ReleasePayload | null {
  if (!isRecord(item) || typeof item.tag !== 'string') return null;
  const match = TAG_RE.exec(item.tag);
  if (!match || item.version !== match[1]) return null;
  return {
    tag: item.tag,
    version: match[1],
    prerelease: Boolean(item.prerelease),
    publishedAt: typeof item.publishedAt === 'string' ? item.publishedAt : '',
  };
}

function withoutPublishedMs(item: ValidatedRelease): ReleasePayload {
  return {
    tag: item.tag,
    version: item.version,
    prerelease: item.prerelease,
    publishedAt: item.publishedAt,
  };
}

async function fetchJson(url: string, fetchImpl: FetchImpl, env: Env): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  const headers: Record<string, string> = { ...GITHUB_HEADERS };
  const token = env.GITHUB_TOKEN;
  if (token !== undefined && token !== null && String(token)) {
    headers.Authorization = `Bearer ${token}`;
  }
  try {
    const res = await fetchImpl(url, { headers, signal: controller.signal });
    if (!res) throw new Error('GitHub API returned no response');
    if (res.status === 404) return null;
    if (res.ok === false || (typeof res.status === 'number' && (res.status < 200 || res.status >= 300))) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchLatestRelease(fetchImpl: FetchImpl, env: Env): Promise<ReleasePayload | null> {
  // Prefer GitHub's stable latest release, but only when every required asset is usable.
  const stable = validateRelease(await fetchJson(LATEST_URL, fetchImpl, env));
  if (stable) return withoutPublishedMs(stable);

  // Otherwise use the newest published prerelease with complete uploaded assets.
  const list = await fetchJson(LIST_URL, fetchImpl, env);
  if (!Array.isArray(list)) return null;
  const candidates = list
    .map(validateRelease)
    .filter((item): item is ValidatedRelease => item !== null && item.prerelease && item.publishedMs > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.publishedMs - a.publishedMs);
  return withoutPublishedMs(candidates[0]);
}

function cacheTime(now?: CacheNow): number {
  const supplied = typeof now === 'function' ? now() : now;
  if (supplied === undefined) return Date.now();
  const value = typeof supplied === 'number'
    ? supplied
    : supplied instanceof Date
      ? supplied.getTime()
      : new Date(supplied).getTime();
  return Number.isFinite(value) ? value : Date.now();
}

function responseOkay(res: Response | null | undefined): boolean {
  if (!res) return false;
  if (typeof res.ok === 'boolean' && !res.ok) return false;
  if (typeof res.status === 'number') return res.status >= 200 && res.status < 300;
  return true;
}

function assertPipelineErrors(payload: unknown): void {
  const rows: unknown[] = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.result)
      ? payload.result
      : [payload];
  for (const row of rows) {
    if (isRecord(row) && row.error !== undefined && row.error !== null) {
      throw new Error(`Redis pipeline error: ${String(row.error)}`);
    }
  }
  if (isRecord(payload) && !Array.isArray(payload) && payload.error !== undefined && payload.error !== null) {
    throw new Error(`Redis pipeline error: ${String(payload.error)}`);
  }
}

async function redisPipeline(
  fetchImpl: FetchImpl,
  config: RedisConfig,
  commands: RedisCommand[],
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetchImpl(`${config.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      signal: controller.signal,
    });
    if (!responseOkay(res)) throw new Error('Redis pipeline failed');
    const payload: unknown = typeof res.json === 'function' ? await res.json() : null;
    assertPipelineErrors(payload);
    return payload;
  } finally {
    clearTimeout(timeout);
  }
}

function firstRedisResult(payload: unknown): unknown {
  let value = payload;
  if (isRecord(value) && !Array.isArray(value) && 'result' in value) {
    value = value.result;
  }
  if (Array.isArray(value)) value = value[0];
  if (isRecord(value) && 'result' in value) value = value.result;
  return value;
}

function parseRedisRelease(raw: unknown): ReleasePayload | null {
  if (raw === undefined || raw === null || raw === '') return null;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (isRecord(value) && value.value && !value.tag) value = value.value;
  return normalizeReleasePayload(value);
}

async function readRedisRelease(fetchImpl: FetchImpl, config: RedisConfig): Promise<ReleasePayload | null> {
  const payload = await redisPipeline(fetchImpl, config, [['GET', REDIS_CACHE_KEY]]);
  return parseRedisRelease(firstRedisResult(payload));
}

async function writeRedisRelease(
  fetchImpl: FetchImpl,
  config: RedisConfig,
  payload: ReleasePayload,
): Promise<void> {
  await redisPipeline(fetchImpl, config, [
    ['SET', REDIS_CACHE_KEY, JSON.stringify(payload)],
    ['EXPIRE', REDIS_CACHE_KEY, REDIS_CACHE_TTL_SECONDS],
  ]);
}

function usableStaleEntry(entry: MemoryEntry | null, now: number): ReleasePayload | null {
  if (!entry || !entry.value) return null;
  const age = now - entry.cachedAt;
  return age >= 0 && age <= STALE_CACHE_TTL_MS ? entry.value : null;
}

async function loadRelease(
  options: NormalizedOptions,
  fetchImpl: FetchImpl,
  env: Env,
  epoch: number,
): Promise<ReleasePayload | null> {
  const redis = redisConfig(env || {});
  let redisReadFailed = false;

  // A shared hit avoids a GitHub lookup altogether in a cold serverless instance.
  if (redis) {
    try {
      const cached = await readRedisRelease(fetchImpl, redis);
      if (cached) {
        if (epoch === cacheEpoch) memoryCache = { value: cached, cachedAt: cacheTime(options.now) };
        return cached;
      }
    } catch {
      redisReadFailed = true;
    }
  }

  try {
    const payload = normalizeReleasePayload(await fetchLatestRelease(fetchImpl, env));
    if (epoch === cacheEpoch) memoryCache = { value: payload, cachedAt: cacheTime(options.now) };
    if (payload && redis) {
      try {
        await writeRedisRelease(fetchImpl, redis, payload);
      } catch {
        // Redis is an optimization; a GitHub success must still be returned.
      }
    }
    return payload;
  } catch (error) {
    if (epoch === cacheEpoch) {
      const stale = usableStaleEntry(memoryCache, cacheTime(options.now));
      if (stale) return stale;
    }
    if (redis && redisReadFailed) {
      try {
        const cached = await readRedisRelease(fetchImpl, redis);
        if (cached) {
          if (epoch === cacheEpoch) memoryCache = { value: cached, cachedAt: cacheTime(options.now) };
          return cached;
        }
      } catch {
        // Preserve the upstream error when neither cache can help.
      }
    }
    throw error;
  }
}

function normalizeOptions(opts: ResolveOptions | FetchImpl): NormalizedOptions {
  if (typeof opts === 'function') {
    return { fetchImpl: opts, env: process.env, now: undefined };
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  return {
    fetchImpl: options.fetchImpl || globalThis.fetch,
    env: options.env === undefined ? process.env : options.env,
    now: options.now,
  };
}

export async function resolveLatestRelease(
  opts: ResolveOptions | FetchImpl = {},
): Promise<ReleasePayload | null> {
  const options = normalizeOptions(opts);
  const fetchImpl = options.fetchImpl;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable');
  const now = cacheTime(options.now);
  if (memoryCache) {
    const age = now - memoryCache.cachedAt;
    if (age >= 0 && age < CACHE_TTL_MS) return memoryCache.value;
  }
  if (inflight) return inflight;

  const epoch = cacheEpoch;
  const pending = loadRelease(options, fetchImpl, options.env || {}, epoch);
  inflight = pending;
  try {
    return await pending;
  } finally {
    if (inflight === pending) inflight = null;
  }
}

export function clearReleaseCache(): void {
  memoryCache = null;
  inflight = null;
  cacheEpoch += 1;
}

export function assetFilename(version: unknown, arch: unknown): string {
  if (typeof version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('invalid version');
  }
  if (typeof arch !== 'string' || !ARCH_LIST.includes(arch)) throw new Error('invalid architecture');
  return `bloodfrost-${version}-${arch}.tar.gz`;
}

export function githubAssetUrl(tag: unknown, filename: unknown): string {
  if (!TAG_RE.test(tag as string) || typeof filename !== 'string' || !filename) {
    throw new Error('invalid release asset');
  }
  return `https://github.com/${REPO_SLUG}/releases/download/${tag}/${filename}`;
}
