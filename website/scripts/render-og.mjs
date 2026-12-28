// Run with Node, Playwright (Chromium), Inter, Liberation Mono and FFmpeg
// with libx264 and libwebp_anim installed. No build step on the deployed site.
// Example: npm install --prefix /tmp/og playwright && /tmp/og/node_modules/.bin/playwright install chromium
// NODE_PATH=/tmp/og/node_modules node website/scripts/render-og.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const card = fileURLToPath(new URL('../assets/bloodfrost-social-card', import.meta.url));
const fps = 25;
const frames = 5 * fps;
const still = process.argv.includes('--still');
const browser = await chromium.launch();
const dir = mkdtempSync(join(tmpdir(), 'bloodfrost-og-'));

function encode(output, ...args) {
  execFileSync('ffmpeg', [
    '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', join(dir, '%03d.png'),
    '-vf', 'scale=1200:630:flags=lanczos', ...args, card + output,
  ], { stdio: 'inherit' });
}

try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 2 });
  await page.setContent('<style>body{margin:0}svg{display:block}</style>' + readFileSync(card + '.svg', 'utf8'));
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Refuse to silently render a different typeface on another machine.
    for (const family of ['Inter Regular', 'Liberation Mono']) {
      const font = new FontFace(family, 'local("' + family + '")');
      await font.load().catch(() => { throw new Error('Missing local font: ' + family); });
    }
    // Close the shaded area independently so its baseline has no stroke.
    const points = document.getElementById('signal').getAttribute('points');
    document.getElementById('fill').setAttribute('d', 'M' + points + 'V94H0Z');
  });
  for (let frame = 0; frame < (still ? 1 : frames); frame++) {
    await page.evaluate(t => {
      const byId = id => document.getElementById(id);
      // The first and last samples have the same height, so two copies wrap seamlessly.
      const points = [...byId('signal').points];
      const width = points.at(-1).x;
      const x = t * width;
      const i = points.findIndex(p => p.x > x);
      const a = points[i - 1], b = points[i];
      const y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
      byId('history').setAttribute('transform', 'translate(' + -x + ' 0)');
      byId('cursor').setAttribute('transform', 'translate(' + width + ' ' + y + ')');
      byId('latency').textContent = Math.round(165 - y) + ' ms';
      byId('packet').style.strokeDashoffset = 16 - ((t * 2 + 0.37) % 1) * 120;
      byId('halo').setAttribute('r', 12 + 3 * Math.sin(4 * Math.PI * t));
    }, frame / frames);
    await page.screenshot({ path: join(dir, String(frame).padStart(3, '0') + '.png') });
  }
  encode('.png', '-frames:v', '1', '-pred', 'mixed', '-compression_level', '9');
  if (!still) {
    encode('.mp4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '17', '-preset', 'slow', '-movflags', '+faststart');
    encode('.webp', '-c:v', 'libwebp_anim', '-quality', '81', '-compression_level', '6', '-loop', '0');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
  await browser.close();
}
