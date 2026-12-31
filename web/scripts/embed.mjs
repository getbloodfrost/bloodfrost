import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(__dirname, "..");
const repoRoot = resolve(webDir, "..");

const distHtmlPath = resolve(webDir, "dist/index.html");
const outBloodPath = resolve(repoRoot, "src/admin_ui.blood");

// 1. Source-level security & air-gap audit on web/src/ and web/index.html
function collectSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectSourceFiles(full, out);
    else if (/\.(ts|tsx|css|html)$/.test(entry)) out.push(full);
  }
  return out;
}

const sourceFiles = [resolve(webDir, "index.html"), ...collectSourceFiles(resolve(webDir, "src"))];
const forbiddenInSource = ["dangerouslySetInnerHTML", "innerHTML", "outerHTML", "insertAdjacentHTML", "http://", "https://"];
for (const file of sourceFiles) {
  const content = readFileSync(file, "utf8");
  for (const token of forbiddenInSource) {
    if (content.includes(token)) {
      throw new Error(`Forbidden token ${JSON.stringify(token)} in source file ${file}`);
    }
  }
  // Model lists come from the session-authenticated providers document. Keep
  // the inference-only endpoint out of every console API caller.
  if (/\bapi(?:<[^>]*>)?\(\s*["']\/v1\/models["']/.test(content)) {
    throw new Error(`Console calls the inference-only /v1/models endpoint in ${file}`);
  }
}

// 2. Compiled single-file HTML air-gap & framing checks
// Vite can emit an untagged control-character string with a literal tab at
// the end of a line. Encode that exact string without changing its JS value.
const html = readFileSync(distHtmlPath, "utf8").trim()
  .replaceAll("=>`\t\n\\r`", "=>`\\t\\n\\r`");

if (html.includes('"##')) {
  throw new Error('Bundled HTML contains Blood raw string terminator "##');
}
if (/<script[^>]+src=/i.test(html)) {
  throw new Error("Bundled HTML contains external <script src=...>");
}
if (/<link[^>]+href=["']https?:/i.test(html)) {
  throw new Error("Bundled HTML contains external <link href=http(s):...>");
}
if (/@import\s+url\(["']?https?:/i.test(html)) {
  throw new Error("Bundled HTML contains external CSS @import URL");
}

const required = [
  "Bloodfrost · Admin Console",
  "resetSessionUI",
  "confirm-dialog",
  "copyText",
  "isGlobalAdmin",
  "/api/auth/status",
  "/api/auth/bootstrap",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/impersonate",
  "/api/auth/impersonate/stop",
  "members_can_create_keys",
  "max_keys_per_member",
  "/api/auth/change-password",
  "/api/auth/invite",
  "/api/auth/accept-invite",
  "/api/auth/signup",
  "/api/invitations",
  "/api/users",
  "/api/teams",
  "/api/virtual-keys",
  "/api/providers",
  "/api/governance/usage",
  "/api/governance/logs",
  "/api/governance/audit-logs",
  "/api/governance/timeseries",
  "/api/playground/chat",
  "/api/providers/health",
  "Callable with this key",
  "bfrost_",
  "max_requests",
  "max_tokens",
  "rpm_limit",
  "/rotate",
  "tabular-nums",
];

for (const marker of required) {
  if (!html.includes(marker)) {
    throw new Error(`Required marker ${JSON.stringify(marker)} missing from bundled HTML`);
  }
}

const bloodSource = `// AUTO-GENERATED from web/ via \`bun --cwd web run build\`. Do not edit directly.
namespace mini_proxy

// The session cookie also reaches frames on sibling subdomains, so refuse all framing.
pub fn admin_html_response() -> str {
    let body = r##"${html}"##
    "HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\nContent-Length: \${body.len()}\\r\\nX-Frame-Options: DENY\\r\\nContent-Security-Policy: frame-ancestors 'none'\\r\\nConnection: close\\r\\n\\r\\n$body"
}

test "admin response has status content type and close framing" {
    let response = admin_html_response()
    assert response.starts_with("HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\n")
    assert response.contains("\\r\\nX-Frame-Options: DENY\\r\\nContent-Security-Policy: frame-ancestors 'none'\\r\\n")
    assert response.contains("\\r\\nConnection: close\\r\\n\\r\\n")
}

test "admin response has exact length and self contained air gapped console" {
    let response = admin_html_response()
    let sections = response.split("\\r\\n\\r\\n")
    assert sections.len() == 2
    let body = sections[1].clone()
    let declared = ""
    for line in sections[0].split("\\r\\n") {
        let .Ok(header) = try line.split_once(":") else { continue }
        if header.before == "Content-Length" {
            declared = header.after.trim().clone()
        }
    }
    assert declared == "\${body.len()}"
    assert body.starts_with("<!DOCTYPE html>")
    assert body.ends_with("</html>")
    assert body.contains("<script")
    assert !body.contains("<script src=")
    assert !body.contains("href=\\"http://")
    assert !body.contains("href=\\"https://")
    assert body.contains("/api/auth/login")
    assert body.contains("/api/teams")
    assert body.contains("/api/virtual-keys")
    assert body.contains("/api/governance/usage")
    assert body.contains("/api/governance/audit-logs")
}

test "admin console includes hardened lifecycle invites and signup endpoints" {
    let body = admin_html_response().split("\\r\\n\\r\\n")[1].clone()
    for marker in [
        "Bloodfrost · Admin Console",
        "resetSessionUI",
        "copyText",
        "confirm-dialog",
        "/api/auth/bootstrap",
        "/api/auth/status",
        "/api/auth/logout",
        "/api/auth/change-password",
        "/api/auth/invite",
        "/api/auth/accept-invite",
        "/api/auth/signup",
        "/api/invitations",
        "isGlobalAdmin",
        "/api/users",
        "Callable with this key",
        "/api/providers",
        "bfrost_",
        "/api/governance/logs",
        "/api/governance/timeseries",
        "/api/playground/chat",
        "/api/providers/health",
        "max_requests",
        "max_tokens",
        "rpm_limit",
        "/rotate",
        "tabular-nums",
    ] {
        assert body.contains(marker)
    }
}
`;

writeFileSync(outBloodPath, bloodSource, "utf8");
const kb = (Buffer.byteLength(html, "utf8") / 1024).toFixed(1);
console.log(`Embedded Bloodfrost React Console into src/admin_ui.blood (${kb} KiB single-file HTML)`);
