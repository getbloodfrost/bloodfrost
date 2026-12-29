import { TAG_RE, resolveLatestRelease, type ReleasePayload } from './_release';
import { extractReferrerHost, recordMetric } from './_metrics';

type ResolveRelease = () => ReleasePayload | null | Promise<ReleasePayload | null>;
type RecordMetric = (event: string, dims: Record<string, unknown>) => unknown;

export interface InstallDeps {
  resolveRelease?: ResolveRelease;
  recordMetric?: RecordMetric;
}

export function buildInstallScript(version: string): string {
  const body = [
    `VERSION=${JSON.stringify(version)}`,
    'if [ "${BLOODFROST_VERSION:-}" != "" ]; then',
    '  VERSION=${BLOODFROST_VERSION#v}',
    'fi',
    'case $VERSION in',
    "  ''|*[!0-9A-Za-z.-]*) echo 'Invalid BLOODFROST_VERSION characters.' >&2; exit 2 ;;",
    'esac',
    "if ! printf '%s\\n' \"$VERSION\" | grep -E '^[0-9]+[.][0-9]+[.][0-9]+(-[0-9A-Za-z.-]+)?$' >/dev/null 2>&1; then",
    "  echo 'Invalid BLOODFROST_VERSION; expected semver without a leading v.' >&2;",
    '  exit 2',
    'fi',
    'INSTALL_DIR=${BLOODFROST_INSTALL_DIR:-$HOME/.local/bin}',
    'case "$INSTALL_DIR" in',
    '  /*) ;;',
    '  *) INSTALL_DIR="$PWD/$INSTALL_DIR" ;;',
    'esac',
    'OS=$(uname -s)',
    'MACHINE=$(uname -m)',
    'case "$OS:$MACHINE" in',
    '  Linux:x86_64|Linux:amd64|Linux:x64) ARCH=linux-x86_64 ;;',
    '  Linux:aarch64|Linux:arm64) ARCH=linux-arm64 ;;',
    '  Darwin:arm64|Darwin:aarch64) ARCH=macos-arm64 ;;',
    "  *) echo \"Unsupported OS/architecture: $OS $MACHINE\" >&2; exit 1 ;;",
    'esac',
    '',
    'PKG="bloodfrost-$VERSION-$ARCH"',
    'ARCHIVE="$PKG.tar.gz"',
    'WORK_DIR=$(mktemp -d)',
    "TMP_BINARY=''",
    'cleanup() {',
    '  rm -rf "$WORK_DIR"',
    '  if [ -n "$TMP_BINARY" ]; then rm -f "$TMP_BINARY"; fi',
    '}',
    'trap cleanup EXIT INT TERM',
    'cd "$WORK_DIR"',
    "  curl -fsSL --proto '=https' --tlsv1.2 \"https://www.bloodfrost.ai/dl/v${VERSION}/${ARCH}?source=install_sh\" -o \"$ARCHIVE\"",
    "  curl -fsSL --proto '=https' --tlsv1.2 \"https://github.com/getbloodfrost/bloodfrost/releases/download/v${VERSION}/SHA256SUMS.txt\" -o SHA256SUMS.txt",
    'if command -v sha256sum >/dev/null 2>&1; then',
    '  grep -F "  $ARCHIVE" SHA256SUMS.txt | sha256sum -c -',
    'elif command -v shasum >/dev/null 2>&1; then',
    '  grep -F "  $ARCHIVE" SHA256SUMS.txt | shasum -a 256 -c -',
    'else',
    "  echo 'Neither sha256sum nor shasum is available.' >&2;",
    '  exit 1',
    'fi',
    'tar -xzf "$ARCHIVE"',
    'BINARY="$WORK_DIR/$PKG/bloodfrost"',
    'if [ ! -f "$BINARY" ]; then',
    "  echo 'Release archive did not contain the expected bloodfrost binary.' >&2;",
    '  exit 1',
    'fi',
    'mkdir -p "$INSTALL_DIR"',
    'TMP_BINARY="$INSTALL_DIR/.bloodfrost.$$"',
    'cp "$BINARY" "$TMP_BINARY"',
    'chmod 0755 "$TMP_BINARY"',
    'mv -f "$TMP_BINARY" "$INSTALL_DIR/bloodfrost"',
    "TMP_BINARY=''",
    "printf 'Installed Bloodfrost %s to %s\\n' \"$VERSION\" \"$INSTALL_DIR/bloodfrost\"",
    'case ":${PATH:-}:" in',
    '  *":$INSTALL_DIR:"*) ;;',
    "  *) printf 'Add %s to your PATH to run bloodfrost directly.\\n' \"$INSTALL_DIR\" >&2 ;;",
    'esac',
  ];
  const lines = [
    '#!/bin/sh',
    'set -eu',
    '',
    'main() {',
    ...body.map((line) => line ? `  ${line}` : ''),
    '}',
    'main "$@"',
    '',
  ];
  return lines.join('\n');
}

function header(request: Request, name: string): string | undefined {
  return request.headers.get(name) ?? undefined;
}

async function currentRelease(resolveRelease: ResolveRelease): Promise<{ tag: string; version: string } | null> {
  const release = await resolveRelease();
  if (release && typeof release.tag === 'string') {
    const match = TAG_RE.exec(release.tag);
    if (match && release.version === match[1]) return { tag: release.tag, version: match[1] };
  }
  return null;
}

function sendUnavailable(request: Request): Response {
  return new Response(request.method === 'HEAD' ? null : JSON.stringify({ error: 'upstream_unavailable' }), {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export function createHandler(deps: InstallDeps = {}): {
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
      let release: { tag: string; version: string } | null;
      try {
        release = await currentRelease(resolveRelease);
      } catch {
        release = null;
      }
      if (!release) return sendUnavailable(request);
      if (request.method === 'GET') {
        try {
          await record('install_script', {
            version: release.version,
            ref_host: extractReferrerHost(header(request, 'referer')),
          });
        } catch { /* The installer remains available during a metrics outage. */ }
      }
      const script = buildInstallScript(release.version);
      return new Response(request.method === 'HEAD' ? null : script, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    },
  };
}

export default createHandler();
