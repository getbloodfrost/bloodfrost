const REPO_SLUG = 'getbloodfrost/bloodfrost';
const RELEASE_ENDPOINT = '/api/latest-release';
const RELEASES_BASE = `https://github.com/${REPO_SLUG}/releases`;
const FALLBACK_VERSION = '0.1.0-alpha.68';
const TAG_RE = /^v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)$/;
const ARCH_RE = /^(linux-x86_64|linux-arm64|macos-arm64)$/;

async function detectPlatformArch() {
  const ua = navigator.userAgent || '';
  const legacyPlatform = navigator.platform || '';
  // Never recommend desktop binaries on mobile/tablet or Windows.
  if (/android|iphone|ipad|ipod|mobile|windows|win32|win64/i.test(ua) || /win/i.test(legacyPlatform)) {
    return null;
  }

  const uaData = navigator.userAgentData;
  if (uaData && uaData.mobile) return null;
  if (uaData && typeof uaData.getHighEntropyValues === 'function') {
    try {
      const hints = await uaData.getHighEntropyValues(['architecture', 'bitness', 'platform']);
      const plat = (hints.platform || uaData.platform || '').toLowerCase();
      const arch = (hints.architecture || '').toLowerCase();
      const bitness = String(hints.bitness || '');
      if (plat === 'macos' && arch === 'arm') return 'macos-arm64';
      if (plat === 'linux' && arch === 'arm' && bitness === '64') return 'linux-arm64';
      if (plat === 'linux' && arch === 'x86' && bitness === '64') return 'linux-x86_64';
      return null;
    } catch { /* Fall through to conservative legacy checks. */ }
  }

  // Without high-entropy hints, do not guess Intel vs Apple Silicon on macOS.
  if (/linux/i.test(legacyPlatform) || /linux/i.test(ua)) {
    const combined = `${legacyPlatform} ${ua}`;
    if (/(aarch64|arm64)/i.test(combined)) return 'linux-arm64';
    if (/(x86_64|amd64|x64)/i.test(combined)) return 'linux-x86_64';
  }
  return null;
}

function platformLabel(arch) {
  if (arch === 'macos-arm64') return 'macOS arm64';
  if (arch === 'linux-arm64') return 'Linux arm64';
  return 'Linux x86_64';
}

function applyReleaseToDom(info) {
  if (!info || typeof info.tag !== 'string') return;
  const match = TAG_RE.exec(info.tag);
  if (!match) return;
  const tag = info.tag;
  const version = match[1];
  const prerelease = Boolean(info.prerelease);
  const publishedAt = typeof info.publishedAt === 'string' ? info.publishedAt : '';
  const tagUrl = `${RELEASES_BASE}/tag/${tag}`;
  const downloadBase = `${RELEASES_BASE}/download/${tag}`;

  for (const el of document.querySelectorAll('[data-release-tag]')) {
    el.textContent = tag;
    if (el.tagName === 'A') el.setAttribute('href', tagUrl);
  }
  for (const el of document.querySelectorAll('[data-release-channel]')) {
    el.textContent = prerelease ? 'Pre-release' : 'Stable';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(publishedAt)) {
    for (const el of document.querySelectorAll('[data-release-date]')) {
      el.textContent = publishedAt;
    }
  }
  for (const el of document.querySelectorAll('[data-release-checksums]')) {
    el.setAttribute('href', `${downloadBase}/SHA256SUMS.txt`);
  }
  for (const el of document.querySelectorAll('[data-release-download]')) {
    const arch = el.getAttribute('data-release-download');
    if (arch && ARCH_RE.test(arch)) {
      el.setAttribute('href', `/dl/${tag}/${arch}?source=web`);
    }
  }
  for (const el of document.querySelectorAll('[data-release-code]')) {
    if (!el.dataset.template) el.dataset.template = el.textContent;
    el.textContent = el.dataset.template.split(FALLBACK_VERSION).join(version);
  }
}

function applyDetectedPlatform(arch, currentRelease) {
  if (!arch || !ARCH_RE.test(arch)) return;
  for (const card of document.querySelectorAll('[data-download-card]')) {
    const isMatch = card.getAttribute('data-download-card') === arch;
    card.classList.toggle('recommended', isMatch);
    const badge = card.querySelector('[data-detected-badge]');
    if (badge) badge.hidden = !isMatch;
  }
  const primary = document.querySelector('[data-primary-download]');
  if (primary) {
    primary.setAttribute('data-release-download', arch);
    const label = primary.querySelector('[data-primary-download-label]');
    if (label) label.textContent = `Download for ${platformLabel(arch)}`;
    if (currentRelease) applyReleaseToDom(currentRelease);
  }
}

const tabSelectors = [];

async function hydrateLatestRelease() {
  const hasReleaseHooks = Boolean(
    document.querySelector('[data-release-tag], [data-release-download], [data-release-checksums], [data-release-code]')
  );
  if (!hasReleaseHooks) return;

  let activeRelease = {
    tag: `v${FALLBACK_VERSION}`,
    prerelease: true,
    publishedAt: '',
  };

  const detectedArch = await detectPlatformArch();
  if (detectedArch) {
    applyDetectedPlatform(detectedArch, activeRelease);
    for (const selectById of tabSelectors) selectById(detectedArch);
  }

  try {
    const response = await fetch(RELEASE_ENDPOINT, { headers: { Accept: 'application/json' } });
    if (!response.ok) return;
    const data = await response.json();
    if (!data || typeof data.tag !== 'string' || !TAG_RE.test(data.tag)) return;
    activeRelease = {
      tag: data.tag,
      prerelease: Boolean(data.prerelease),
      publishedAt: typeof data.publishedAt === 'string' ? data.publishedAt : '',
    };
    applyReleaseToDom(activeRelease);
  } catch { /* Keep static fallback release when offline or local preview has no API route. */ }
}

async function copyCommand(sample, text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Plain HTTP and restricted contexts may lack clipboard access.
    const label = document.createElement('label');
    label.className = 'manual-label';
    label.textContent = 'Select and copy the example below.';
    const field = document.createElement('textarea');
    field.className = 'manual';
    field.readOnly = true;
    field.rows = 4;
    field.value = text;
    label.append(field);
    sample.append(label);
    field.focus({ preventScroll: true });
    field.select();
    try {
      if (document.execCommand('copy')) {
        label.remove();
        return true;
      }
    } catch { /* Leave the selection available for manual copying. */ }
    field.scrollIntoView({ block: 'nearest' });
    return false;
  }
}

const copyStatus = document.getElementById('copy-status');
for (const sample of document.querySelectorAll('.sample')) {
  const button = document.getElementById('copy-button').content.firstElementChild.cloneNode(true);
  const label = button.querySelector('span');
  const bar = sample.querySelector('.sample-bar');
  const step = bar.textContent;
  button.setAttribute('aria-label', 'Copy example for ' + step);
  bar.append(button);
  let timer;
  button.addEventListener('click', async () => {
    clearTimeout(timer);
    sample.querySelector('.manual-label')?.remove();
    copyStatus.textContent = '';
    const copied = await copyCommand(sample, sample.querySelector('code').textContent);
    copyStatus.textContent = copied ? 'Copied example for ' + step : 'Copy the selected text manually.';
    if (copied) {
      button.focus({ preventScroll: true });
      label.textContent = 'Copied';
      timer = setTimeout(() => { label.textContent = 'Copy'; }, 2000);
      const target = sample.dataset.copyTarget;
      if (target) {
        const page = window.location.pathname;
        try {
          const request = fetch('/api/event', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ event: 'copy_snippet', target, page }),
            keepalive: true,
          });
          if (request && typeof request.catch === 'function') request.catch(() => {});
        } catch { /* Copy tracking is best-effort and never affects copying. */ }
      }
    }
  });
}

// Leave all examples readable when scripts are disabled.
for (const group of document.querySelectorAll('.tabs')) {
  const list = document.createElement('div');
  list.className = 'tablist';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', group.dataset.label);
  const panels = Array.from(group.querySelectorAll('.panel'));
  const buttons = panels.map((panel, index) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = panel.id + '-tab';
    tab.textContent = panel.dataset.tab;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', event => {
      const count = panels.length;
      let next;
      switch (event.key) {
        case 'ArrowLeft': next = (index + count - 1) % count; break;
        case 'ArrowRight': next = (index + 1) % count; break;
        case 'Home': next = 0; break;
        case 'End': next = count - 1; break;
        default: return;
      }
      event.preventDefault();
      select(next);
      buttons[next].focus();
    });
    list.append(tab);
    return tab;
  });
  function select(index) {
    buttons.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = i !== index;
    });
  }
  select(0);
  group.prepend(list);
  if (group.hasAttribute('data-auto-platform')) {
    tabSelectors.push((arch) => {
      const idx = panels.findIndex((p) => p.id === arch);
      if (idx >= 0) select(idx);
    });
  }
}

hydrateLatestRelease();
