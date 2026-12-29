const REPO_SLUG = 'getbloodfrost/bloodfrost';
const LATEST_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
const LIST_URL = `https://api.github.com/repos/${REPO_SLUG}/releases?per_page=10`;
const TAG_RE = /^v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$/;
const GITHUB_HEADERS = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'bloodfrost-website-release-resolver',
};

function validateRelease(item) {
  if (!item || item.draft || typeof item.tag_name !== 'string') return null;
  const match = TAG_RE.exec(item.tag_name);
  if (!match || !Array.isArray(item.assets)) return null;
  const version = match[1];
  const required = [
    'SHA256SUMS.txt',
    `bloodfrost-${version}-linux-x86_64.tar.gz`,
    `bloodfrost-${version}-linux-arm64.tar.gz`,
    `bloodfrost-${version}-macos-arm64.tar.gz`,
  ];
  const byName = new Map();
  for (const asset of item.assets) {
    if (asset && typeof asset.name === 'string') {
      byName.set(asset.name, asset);
    }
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

async function fetchJson(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(url, { headers: GITHUB_HEADERS, signal: controller.signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveLatestRelease() {
  // Stable-first policy: prefer GitHub's latest full release when one exists and has all assets.
  const stable = validateRelease(await fetchJson(LATEST_URL));
  if (stable) {
    const { publishedMs, ...payload } = stable;
    return payload;
  }

  // Otherwise fall back to the newest published prerelease with complete uploaded assets.
  const list = await fetchJson(LIST_URL);
  if (!Array.isArray(list)) return null;
  const candidates = list
    .map(validateRelease)
    .filter((item) => item && item.prerelease && item.publishedMs > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.publishedMs - a.publishedMs);
  const { publishedMs, ...payload } = candidates[0];
  return payload;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    res.end();
    return;
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  try {
    const payload = await resolveLatestRelease();
    if (!payload) {
      res.statusCode = 503;
      res.setHeader('Cache-Control', 'no-store');
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'no_valid_release' }));
      return;
    }
    res.statusCode = 200;
    res.setHeader(
      'Cache-Control',
      'public, max-age=300, s-maxage=900, stale-while-revalidate=3600, stale-if-error=86400'
    );
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(payload));
  } catch {
    res.statusCode = 503;
    res.setHeader('Cache-Control', 'no-store');
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'upstream_unavailable' }));
  }
};
