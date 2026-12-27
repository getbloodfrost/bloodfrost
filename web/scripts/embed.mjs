import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(__dirname, "..");
const repoRoot = resolve(webDir, "..");

const templatePath = resolve(webDir, "index.template.html");
const cssPath = resolve(webDir, "dist/app.css");
const jsPath = resolve(webDir, "dist/app.js");
const outBloodPath = resolve(repoRoot, "src/admin_ui.blood");

const template = readFileSync(templatePath, "utf8");
const css = readFileSync(cssPath, "utf8").trim();
const js = readFileSync(jsPath, "utf8").trim();

if (js.includes("</script") || css.includes("</style")) {
  throw new Error("Bundle contains closing script/style tag that would break HTML embedding");
}

const html = template
  .replace("/*__INLINE_CSS__*/", () => css)
  .replace("/*__INLINE_JS__*/", () => js)
  .trim();

const forbidden = [
  "http://",
  "https://",
  "innerHTML",
  "http",
  "event.currentTarget.reset()",
  '"##',
];

for (const token of forbidden) {
  if (html.includes(token)) {
    const idx = html.indexOf(token);
    const snippet = html.slice(Math.max(0, idx - 40), idx + 60);
    throw new Error(`Forbidden token ${JSON.stringify(token)} found in bundled HTML near: ${JSON.stringify(snippet)}`);
  }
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
  "/v1/models",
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

const bloodSource = `// AUTO-GENERATED from web/ via \`npm --prefix web run build\`. Do not edit directly.
namespace mini_proxy

pub fn admin_html_response() -> str {
    let body = r##"${html}"##
    "HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\nContent-Length: \${body.len()}\\r\\nConnection: close\\r\\n\\r\\n$body"
}

test "admin response has status content type and close framing" {
    let response = admin_html_response()
    assert response.starts_with("HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\n")
    assert response.contains("\\r\\nConnection: close\\r\\n\\r\\n")
}

test "admin response has exact length and self contained console markers" {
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
    assert body.contains("<script>")
    assert body.contains("/api/auth/login")
    assert body.contains("/api/teams")
    assert body.contains("/api/virtual-keys")
    assert body.contains("/api/governance/usage")
    assert body.contains("/api/governance/audit-logs")
    assert !body.contains("http")
    assert !body.contains("innerHTML")
    assert !body.contains("event.currentTarget.reset()")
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
        "/v1/models",
        "/api/providers",
        "bfrost_",
        "/api/governance/logs",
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
console.log(`Embedded Bloodfrost Admin Console into src/admin_ui.blood (${kb} KiB HTML)`);
