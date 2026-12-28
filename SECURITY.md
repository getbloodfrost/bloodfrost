# Security Policy

## Scope & Pre-Alpha Notice

Bloodfrost is built on Blood 0.0.26, a pre-alpha toolchain whose standard-library cryptography primitives (`std.crypto`) are unaudited. Terminate TLS in a hardened reverse proxy (such as Caddy, Nginx, HAProxy, or Cloudflare) and keep management APIs bound to loopback or a private mesh (such as Tailscale) unless additional transport hardening is in place.

## Reporting a Vulnerability

Please report security issues privately to [security@bloodfrost.ai](mailto:security@bloodfrost.ai) before opening a public issue. Include reproduction steps, affected endpoints, and expected vs. actual behavior.
