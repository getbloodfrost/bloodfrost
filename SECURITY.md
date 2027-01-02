# Security Policy

## Scope & Pre-Alpha Notice

Bloodfrost is built on Blood 0.0.30, a pre-alpha toolchain. Production TLS (`tls.awslc`), password hashing (Argon2id), WebAuthn passkey verification (ES256, Ed25519, RS256), and Ed25519 license verification run through Blood's AWS-LC provider (`crypto.awslc`), while the Blood toolchain itself and its bindings are pre-alpha and unaudited. Terminate TLS in a hardened reverse proxy (such as Caddy, Nginx, HAProxy, or Cloudflare) and keep management APIs bound to loopback or a private mesh (such as Tailscale) unless additional transport hardening is in place.

## Reporting a Vulnerability

Please report security issues privately to [security@bloodfrost.ai](mailto:security@bloodfrost.ai) before opening a public issue. Include reproduction steps, affected endpoints, and expected vs. actual behavior.
