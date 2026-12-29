import { beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as releaseModule from '../website/api/_release.ts';
import * as metricsModule from '../website/api/_metrics.ts';
import * as latestRelease from '../website/api/latest-release.ts';
import * as dl from '../website/api/dl.ts';
import * as install from '../website/api/install.ts';
import * as event from '../website/api/event.ts';
import * as metricsSummary from '../website/api/metrics-summary.ts';

const {
  validateRelease,
  resolveLatestRelease,
  assetFilename,
  githubAssetUrl,
} = releaseModule;
const {
  recordMetric,
  readMetricsSummary,
  parseGatewayUserAgent,
  extractReferrerHost,
} = metricsModule;

type Command = Array<string | number>;

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface GithubReleaseOptions {
  prerelease?: boolean;
  publishedAt?: string;
  assets?: Array<{ name: string; state: string; size: number }>;
}

function githubRelease(
  tag: string,
  { prerelease = true, publishedAt = '2026-01-02T00:00:00Z', assets }: GithubReleaseOptions = {},
) {
  const version = tag.slice(1);
  return {
    tag_name: tag,
    draft: false,
    prerelease,
    published_at: publishedAt,
    assets: assets || [
      'SHA256SUMS.txt',
      `bloodfrost-${version}-linux-x86_64.tar.gz`,
      `bloodfrost-${version}-linux-arm64.tar.gz`,
      `bloodfrost-${version}-macos-arm64.tar.gz`,
    ].map((name) => ({ name, state: 'uploaded', size: 123 })),
  };
}

function releasePayload(tag = 'v0.2.0') {
  return {
    tag,
    version: tag.slice(1),
    prerelease: true,
    publishedAt: '2026-01-02',
  };
}

interface RequestOptions {
  body?: string;
}

function request(
  method = 'GET',
  query: Record<string, string> = {},
  headers: Record<string, string> = {},
  options: RequestOptions = {},
): Request {
  const url = new URL('https://www.bloodfrost.ai/api/test');
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return new Request(url, { method, headers, body: options.body });
}

describe('website API', () => {
  beforeEach(() => {
    releaseModule.clearReleaseCache();
  });

  test('_release validates assets and builds asset URLs', async () => {
    const stable = githubRelease('v0.2.0', { prerelease: false, publishedAt: '2026-02-03T00:00:00Z' });
    expect(validateRelease(stable)?.version).toBe('0.2.0');
    const incomplete = githubRelease('v0.2.0');
    incomplete.assets.pop();
    expect(validateRelease(incomplete)).toBeNull();
    const result = await resolveLatestRelease({
      fetchImpl: async () => jsonResponse(stable),
    });
    expect(result?.tag).toBe('v0.2.0');
    expect(assetFilename('0.2.0', 'linux-arm64')).toBe('bloodfrost-0.2.0-linux-arm64.tar.gz');
    expect(githubAssetUrl('v0.2.0', 'SHA256SUMS.txt')).toBe(
      'https://github.com/getbloodfrost/bloodfrost/releases/download/v0.2.0/SHA256SUMS.txt',
    );
  });

  test('_release sends bearer auth, caches, and coalesces concurrent lookups', async () => {
    let calls = 0;
    const fetchImpl = async (_url: string, options?: RequestInit) => {
      calls += 1;
      const headers = options?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer github-token');
      await new Promise((resolve) => setTimeout(resolve, 10));
      return jsonResponse(githubRelease('v0.2.0', { prerelease: false }));
    };
    const options = { fetchImpl, env: { GITHUB_TOKEN: 'github-token' } };
    const [first, second] = await Promise.all([
      resolveLatestRelease(options),
      resolveLatestRelease(options),
    ]);
    expect(first?.tag).toBe('v0.2.0');
    expect(second?.tag).toBe('v0.2.0');
    expect(calls).toBe(1);
    const cached = await resolveLatestRelease({
      fetchImpl: async () => { throw new Error('cache was not used'); },
      env: {},
    });
    expect(cached?.tag).toBe('v0.2.0');
    expect(calls).toBe(1);
  });

  test('_release serves stale memory only inside the 24-hour error window', async () => {
    let now = 0;
    let fail = false;
    const fetchImpl = async () => {
      if (fail) throw new Error('GitHub offline');
      return jsonResponse(githubRelease('v0.2.0'));
    };
    const options = { fetchImpl, env: {}, now: () => now };
    await resolveLatestRelease(options);
    now = 600001;
    fail = true;
    expect((await resolveLatestRelease(options))?.tag).toBe('v0.2.0');
    now = 86400001;
    await expect(resolveLatestRelease(options)).rejects.toThrow('GitHub offline');
  });

  test('_release writes and reads the shared Redis cache with a 600 second expiry', async () => {
    let stored: string | null = null;
    let githubFails = false;
    const pipelines: Command[][] = [];
    const fetchImpl = async (url: string, options?: RequestInit) => {
      if (url.includes('api.github.com')) {
        if (githubFails) throw new Error('GitHub offline');
        return jsonResponse(githubRelease('v0.2.0'));
      }
      if (url.endsWith('/pipeline')) {
        const commands = JSON.parse(String(options?.body)) as Command[];
        pipelines.push(commands);
        if (commands[0][0] === 'GET') return jsonResponse([{ result: stored }]);
        if (commands[0][0] === 'SET') {
          stored = String(commands[0][2]);
          return jsonResponse(commands.map(() => ({ result: 'OK' })));
        }
      }
      throw new Error(`unexpected URL: ${url}`);
    };
    const env = {
      UPSTASH_REDIS_REST_URL: 'https://redis.example',
      UPSTASH_REDIS_REST_TOKEN: 'redis-token',
    };
    await resolveLatestRelease({ fetchImpl, env });
    expect(stored).toBeTruthy();
    expect(pipelines.some((commands) => commands.some((command) =>
      command[0] === 'EXPIRE' && command[1] === 'bf:cache:latest_release' && command[2] === 600
    ))).toBe(true);
    releaseModule.clearReleaseCache();
    githubFails = true;
    const fallback = await resolveLatestRelease({ fetchImpl, env });
    expect(fallback?.tag).toBe('v0.2.0');
  });

  test('install and dl return 503 instead of downgrading when no release is cached', async () => {
    const resolveRelease = async () => { throw new Error('GitHub offline'); };
    const record = async () => ({ sent: false });
    const installResponse = await install.createHandler({
      resolveRelease,
      recordMetric: record,
    }).fetch(request());
    expect(installResponse.status).toBe(503);
    expect(installResponse.headers.get('cache-control')).toBe('no-store');
    expect(await installResponse.json()).toEqual({ error: 'upstream_unavailable' });

    const dlResponse = await dl.createHandler({
      resolveRelease,
      recordMetric: record,
    }).fetch(request('GET', { arch: 'linux-x86_64' }));
    expect(dlResponse.status).toBe(503);
    expect(dlResponse.headers.get('cache-control')).toBe('no-store');

    const explicitResponse = await dl.createHandler({
      resolveRelease,
      recordMetric: record,
    }).fetch(request('GET', { arch: 'linux-x86_64', tag: 'v0.2.0' }));
    expect(explicitResponse.status).toBe(302);
  });

  test('_metrics rejects private referrer hosts and accepts public hostnames', () => {
    for (const referer of [
      'http://203.0.113.7/x',
      'http://[::1]/x',
      'http://localhost/x',
      'https://intranet.local/x',
      'https://myhost/x',
    ]) {
      expect(extractReferrerHost(referer)).toBe('');
    }
    expect(extractReferrerHost('https://github.com/org/repo')).toBe('github.com');
    expect(parseGatewayUserAgent('bloodfrost/0.1.0-alpha.68 (linux-x86_64; binary)')).toEqual({
      version: '0.1.0-alpha.68',
      arch: 'linux-x86_64',
      runtime: 'binary',
    });
  });

  test('_metrics uses only Redis, bounds versions, and expires daily keys for 90 days', async () => {
    const source = readFileSync(new URL('../website/api/_metrics.ts', import.meta.url), 'utf8');
    expect(/posthog/i.test(source)).toBe(false);
    const calls: Array<{ url: string; options?: RequestInit }> = [];
    const result = await recordMetric('binary_download', {
      version: 'x'.repeat(80),
      arch: 'linux-x86_64',
      ref_host: 'https://github.com/private/path',
    }, {
      env: {
        UPSTASH_REDIS_REST_URL: 'https://redis.example/',
        UPSTASH_REDIS_REST_TOKEN: 'redis-token',
      },
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return jsonResponse([]);
      },
      now: '2026-01-02T12:00:00Z',
    });
    expect(result).toEqual({ sent: true });
    expect(calls.length).toBe(1);
    const commands = JSON.parse(String(calls[0].options?.body)) as Command[];
    expect(commands.some((command) => command[0] === 'EXPIRE'
      && command[1] === 'bf:metrics:2026-01-02' && command[2] === 7776000)).toBe(true);
    const versionCommand = commands.find((command) => command[2] === 'binary_download:version:' + 'x'.repeat(32));
    expect(versionCommand).toBeTruthy();
    expect(commands.some((command) => String(command[2]).includes('x'.repeat(33)))).toBe(false);

    let otherCalls = 0;
    expect(await recordMetric('copy_snippet', {}, {
      env: { POSTHOG_API_KEY: 'unused' },
      fetchImpl: async () => { otherCalls += 1; return jsonResponse({}); },
    })).toEqual({ sent: false });
    expect(otherCalls).toBe(0);
  });

  test('_metrics reads totals and propagates HTTP and command errors', async () => {
    const env = {
      UPSTASH_REDIS_REST_URL: 'https://redis.example',
      UPSTASH_REDIS_REST_TOKEN: 'token',
    };
    const summary = await readMetricsSummary(2, {
      env,
      fetchImpl: async (_url, options) => {
        const commands = JSON.parse(String(options?.body)) as Command[];
        if (commands[0][0] === 'SMEMBERS') {
          return jsonResponse([{ result: ['2026-01-01', '2026-01-03', '2026-01-02'] }]);
        }
        return jsonResponse(commands.map((command) => ({
          result: String(command[1]).endsWith('03')
            ? { 'update_check:total': '2', 'update_check:arch:linux-arm64': '1' }
            : { 'update_check:total': '3' },
        })));
      },
    });
    expect(summary).toEqual({
      configured: true,
      days: ['2026-01-03', '2026-01-02'],
      totals: { 'update_check:total': 5, 'update_check:arch:linux-arm64': 1 },
    });
    await expect(readMetricsSummary(30, {
      env,
      fetchImpl: async () => jsonResponse({}, 500),
    })).rejects.toThrow('metrics pipeline failed');
    await expect(readMetricsSummary(30, {
      env,
      fetchImpl: async () => jsonResponse([{ error: 'ERR redis unavailable' }]),
    })).rejects.toThrow(/redis unavailable/);
  });

  test('metrics-summary returns 503 for Redis HTTP and pipeline command failures', async () => {
    for (const fetchImpl of [
      async () => jsonResponse({}, 500),
      async () => jsonResponse([{ error: 'ERR redis unavailable' }]),
    ]) {
      const handler = metricsSummary.createHandler({
        env: {
          METRICS_ADMIN_TOKEN: 'secret',
          UPSTASH_REDIS_REST_URL: 'https://redis.example',
          UPSTASH_REDIS_REST_TOKEN: 'token',
        },
        readSummary: (days, options) => readMetricsSummary(days, { ...options, fetchImpl }),
      });
      const response = await handler.fetch(request('GET', {}, { authorization: 'Bearer secret' }));
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ error: 'upstream_unavailable' });
    }
  });

  test('latest-release never counts HEAD and starts gateway metrics and release lookup together', async () => {
    let metricCalls = 0;
    const headHandler = latestRelease.createHandler({
      resolveRelease: async () => releasePayload(),
      recordMetric: async () => { metricCalls += 1; },
    });
    const headResponse = await headHandler.fetch(request('HEAD', {}, {
      'user-agent': 'bloodfrost/0.2.0 (linux-x86_64; binary)',
    }));
    expect(headResponse.status).toBe(200);
    expect(await headResponse.text()).toBe('');
    expect(metricCalls).toBe(0);

    let releaseStarted = false;
    let metricStarted = false;
    let finishRelease: ((value: ReturnType<typeof releasePayload>) => void) | undefined;
    let finishMetric: ((value: { sent: boolean }) => void) | undefined;
    const handler = latestRelease.createHandler({
      resolveRelease: () => {
        releaseStarted = true;
        return new Promise<ReturnType<typeof releasePayload>>((resolve) => { finishRelease = resolve; });
      },
      recordMetric: () => {
        metricStarted = true;
        return new Promise<{ sent: boolean }>((resolve) => { finishMetric = resolve; });
      },
    });
    const pending = handler.fetch(request('GET', { client: 'gateway' }));
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(releaseStarted).toBe(true);
      expect(metricStarted).toBe(true);
    } finally {
      if (finishRelease) finishRelease(releasePayload());
      if (finishMetric) finishMetric({ sent: true });
      await pending;
    }
    const response = await pending;
    expect(response.status).toBe(200);
  });

  test('event normalizes page trailing slashes before allowlisting', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const handler = event.createHandler({
      recordMetric: async (name, dims) => { calls.push([name, dims]); return { sent: true }; },
    });
    for (const [input, expected] of [['/downloads', '/downloads/'], ['/docs', '/docs/']]) {
      const response = await handler.fetch(request('POST', {}, { origin: 'https://www.bloodfrost.ai' }, {
        body: JSON.stringify({ event: 'copy_snippet', target: 'install_sh', page: input }),
      }));
      expect(response.status).toBe(204);
      expect(calls.at(-1)).toEqual(['copy_snippet', { target: 'install_sh', page: expected }]);
    }
  });

  test('installer wraps its body, uses HTTPS-only curl, and traps cleanup', () => {
    const script = install.buildInstallScript('0.2.0');
    expect(script).toMatch(/main\(\) \{/);
    expect(script).toMatch(/main "\$@"\s*$/);
    expect(script).toMatch(/trap cleanup EXIT INT TERM/);
    expect(script).toMatch(/curl -fsSL --proto '=https' --tlsv1\.2/);
    expect(script.indexOf('INSTALL_DIR="$PWD/$INSTALL_DIR"')).toBeLessThan(script.indexOf('cd "$WORK_DIR"'));
    const syntax = spawnSync('sh', ['-n'], { input: script, encoding: 'utf8' });
    expect(syntax.status).toBe(0);
  });

  test('installer installs a relative BLOODFROST_INSTALL_DIR with stubbed curl', () => {
    const root = mkdtempSync(join(tmpdir(), 'bloodfrost-install-test-'));
    try {
      const fixture = join(root, 'fixture');
      const work = join(root, 'work');
      const stubBin = join(root, 'bin');
      mkdirSync(fixture, { recursive: true });
      mkdirSync(work, { recursive: true });
      mkdirSync(stubBin, { recursive: true });
      const pkg = 'bloodfrost-0.2.0-linux-x86_64';
      const archive = `${pkg}.tar.gz`;
      mkdirSync(join(fixture, pkg), { recursive: true });
      writeFileSync(join(fixture, pkg, 'bloodfrost'), '#!/bin/sh\necho fixture-binary\n', { mode: 0o755 });
      const tar = spawnSync('tar', ['-czf', join(fixture, archive), '-C', fixture, pkg], { encoding: 'utf8' });
      expect(tar.status).toBe(0);
      const sum = spawnSync('sha256sum', [join(fixture, archive)], { encoding: 'utf8' });
      expect(sum.status).toBe(0);
      const digest = sum.stdout.trim().split(/\s+/)[0];
      writeFileSync(join(fixture, 'SHA256SUMS.txt'), `${digest}  ${archive}\n`);
      const curl = join(stubBin, 'curl');
      writeFileSync(curl, `#!/bin/sh
out=
url=
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    --proto) shift 2 ;;
    --tlsv1.2|-fsSL) shift ;;
    *) url=$1; shift ;;
  esac
done
case "$url" in
  *SHA256SUMS.txt) cp "$FIXTURE_DIR/SHA256SUMS.txt" "$out" ;;
  *) cp "$FIXTURE_DIR/$FIXTURE_ARCHIVE" "$out" ;;
esac
`, { mode: 0o755 });
      chmodSync(curl, 0o755);
      const result = spawnSync('sh', [], {
        input: install.buildInstallScript('0.2.0'),
        cwd: work,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${stubBin}:${process.env.PATH || '/usr/bin:/bin'}`,
          HOME: work,
          BLOODFROST_VERSION: '0.2.0',
          BLOODFROST_INSTALL_DIR: './bin',
          FIXTURE_DIR: fixture,
          FIXTURE_ARCHIVE: archive,
        },
      });
      expect(result.status).toBe(0);
      const installed = join(work, 'bin', 'bloodfrost');
      expect(existsSync(installed)).toBe(true);
      expect(readFileSync(installed, 'utf8')).toBe('#!/bin/sh\necho fixture-binary\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('_release selects the newest complete prerelease when stable is unusable', async () => {
    const older = githubRelease('v0.1.0-beta.1', { publishedAt: '2026-01-01T00:00:00Z' });
    const newer = githubRelease('v0.1.0-beta.2', { publishedAt: '2026-01-03T00:00:00Z' });
    const incomplete = githubRelease('v0.1.0-beta.3', { publishedAt: '2026-01-04T00:00:00Z' });
    incomplete.assets.pop();
    const result = await resolveLatestRelease({
      fetchImpl: async (url) => {
        if (url.endsWith('/releases/latest')) return jsonResponse(incomplete);
        return jsonResponse([older, newer, incomplete]);
      },
    });
    expect(result?.tag).toBe('v0.1.0-beta.2');
    expect(result?.publishedAt).toBe('2026-01-03');
  });

  test('dl redirects valid assets and preserves validation and HEAD behavior', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const handler = dl.createHandler({
      resolveRelease: async () => releasePayload(),
      recordMetric: async (name, dims) => { calls.push([name, dims]); return { sent: true }; },
    });
    const response = await handler.fetch(request('GET', {
      arch: 'linux-x86_64', tag: 'latest', source: 'web',
    }, {
      referer: 'https://www.bloodfrost.ai/downloads/?private=query',
    }));
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(
      'https://github.com/getbloodfrost/bloodfrost/releases/download/v0.2.0/bloodfrost-0.2.0-linux-x86_64.tar.gz',
    );
    expect(calls[0][1].ref_host).toBe('www.bloodfrost.ai');
    const headResponse = await handler.fetch(request('HEAD', { arch: 'linux-arm64', tag: 'v0.2.0' }));
    expect(headResponse.status).toBe(302);
    expect(await headResponse.text()).toBe('');
    expect(calls.length).toBe(1);
    const invalidQueries: Record<string, string>[] = [
      { arch: 'windows' },
      { arch: 'linux-arm64', tag: 'bad' },
    ];
    for (const query of invalidQueries) {
      const invalid = await handler.fetch(request('GET', query));
      expect(invalid.status).toBe(400);
    }
  });

  test('install serves a script and records only GET requests', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const handler = install.createHandler({
      resolveRelease: async () => releasePayload(),
      recordMetric: async (name, dims) => { calls.push([name, dims]); return { sent: true }; },
    });
    const response = await handler.fetch(request('GET', {}, {
      referer: 'https://www.bloodfrost.ai/downloads/',
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/^#!\/bin\/sh\nset -eu/);
    expect(calls[0][0]).toBe('install_script');
    const headResponse = await handler.fetch(request('HEAD'));
    expect(headResponse.status).toBe(200);
    expect(await headResponse.text()).toBe('');
    expect(calls.length).toBe(1);
  });

  test('event enforces origin, JSON, body size, and strict allowlists', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const handler = event.createHandler({
      recordMetric: async (name, dims) => { calls.push([name, dims]); return { sent: true }; },
    });
    const crossOrigin = await handler.fetch(request('POST', {}, { origin: 'https://evil.example' }, {
      body: JSON.stringify({ event: 'copy_snippet', target: 'shell', page: '/' }),
    }));
    expect(crossOrigin.status).toBe(403);
    const oversized = await handler.fetch(request('POST', {}, {}, { body: 'x'.repeat(513) }));
    expect(oversized.status).toBe(413);
    const invalidJson = await handler.fetch(request('POST', {}, {}, { body: '{' }));
    expect(invalidJson.status).toBe(400);
    const badTarget = await handler.fetch(request('POST', {}, { origin: 'https://bloodfrost.ai' }, {
      body: JSON.stringify({ event: 'copy_snippet', target: 'bad', page: '/' }),
    }));
    expect(badTarget.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  test('metrics-summary hides unconfigured endpoint and checks bearer token', async () => {
    let reads = 0;
    const unconfigured = metricsSummary.createHandler({
      env: {},
      readSummary: async () => {
        reads += 1;
        return { configured: false, days: [], totals: {} };
      },
    });
    const missing = await unconfigured.fetch(request());
    expect(missing.status).toBe(404);
    expect(reads).toBe(0);
    const handler = metricsSummary.createHandler({
      env: { METRICS_ADMIN_TOKEN: 'secret-token' },
      readSummary: async () => {
        reads += 1;
        return { configured: true, days: [], totals: {} };
      },
    });
    const wrong = await handler.fetch(request('GET', {}, { authorization: 'Bearer wrong' }));
    expect(wrong.status).toBe(401);
    expect(reads).toBe(0);
    const valid = await handler.fetch(request('GET', {}, { authorization: 'Bearer secret-token' }));
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ configured: true, days: [], totals: {} });
    expect(reads).toBe(1);
  });

  test('vercel configuration retains installer and download rewrites', () => {
    const config = JSON.parse(readFileSync(new URL('../website/vercel.json', import.meta.url), 'utf8'));
    expect(config.rewrites).toEqual([
      { source: '/install.sh', destination: '/api/install' },
      { source: '/dl/:arch', destination: '/api/dl?arch=:arch' },
      { source: '/dl/:tag/:arch', destination: '/api/dl?tag=:tag&arch=:arch' },
    ]);
    expect(config.bunVersion).toBe('1.4.x');
    expect(config.$schema).toBe('https://openapi.vercel.sh/vercel.json');
  });
});
