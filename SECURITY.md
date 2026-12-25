# Security Policy

OWS (Odysseus Workspace) is a self-hosted AI workspace with privileged local capabilities. Please do not run it as a public, unauthenticated service.

## Supported Versions

| Version | Supported |
|---|---|
| `3.1.x` (default branch) | Yes |
| `< 3.1.0` | No (please upgrade) |

## Scope & Trust Boundary

OWS is designed for trusted users on a private network, not direct public internet exposure. Admin accounts intentionally have privileged capabilities (shell execution, file access, integrations, updates, and local controls), while non-admin accounts are restricted.

- **HotDrop (LAN Transfer):** designed for direct PC-to-phone file sharing over the same local network using a pairing PIN/QR code. Because local LAN traffic uses plain `http://`, avoid transferring sensitive data over untrusted public Wi-Fi; prefer a private network, PC Mobile Hotspot, or a VPN/Tailscale tunnel.

## Deployment Guidance

- Keep `AUTH_ENABLED=true` for any network-accessible deployment.
- Keep `LOCALHOST_BYPASS=false` outside local development.
- Set `SECURE_COOKIES=true` when OWS is served through HTTPS by a trusted reverse proxy or private access gateway.
- Bind to `127.0.0.1` (`APP_BIND=127.0.0.1`) unless LAN access (such as HotDrop) is explicitly needed, and restrict firewall rules to Private networks whenever possible.
- Use HTTPS when exposing the app beyond localhost.
- Put the authenticated web/API entrypoint behind a trusted reverse proxy or private access layer such as Cloudflare Access, Tailscale, or a VPN.
- Keep ChromaDB, SearXNG, ntfy, Ollama, vLLM, llama.cpp, databases, and raw model/provider APIs internal-only.
- Protect `.env`, `data/`, `logs/`, uploads, generated media, backups, auth/session files, database files, API keys, and model/provider tokens.
- Disable open signup unless you intentionally want new accounts.
- Keep demo/test users non-admin, and remove them entirely on serious deployments.
- Give admin accounts strong passwords and enable 2FA where possible.
- Leave high-risk agent tools restricted to admins: shell, Python, file read/write, email send/read, MCP, app API, task/skill/memory management, settings, tokens, and model serving.
- Rotate API keys, webhook secrets, and API tokens if they appear in logs, screenshots, demos, or shared chats.
- Common internal-only ports are OWS `7000`, SearXNG `8080`, ntfy `8091`, ChromaDB `8100`, Ollama `11434`, and local model/provider APIs such as `8000-8020`.

## Security Hardening Summary (`V3.1.5`)

- Enforced authentication and admin authorization across media, downloader, and local utility routes.
- Added outbound URL validation (anti-SSRF, including IPv4-mapped IPv6 and redirect-hop checks) and FFmpeg protocol restrictions.
- Enforced standard TLS certificate and hostname verification for streaming and translation helpers.
- Added archive path traversal (Zip Slip) and symlink checks to the updater extraction flow.
- Hardened the Turnstile verification frame with script-safe escaping and CSP nonce support, and narrowed CSP `frame-src` to required origins.
- Improved authentication hygiene with atomic single-use 2FA backup code consumption and constant-time webhook token comparison.
- Hardened HotDrop LAN transfer with admin-only PC management endpoints, a 12-character pairing PIN with constant-time validation, per-IP failed-PIN rate limiting, and authenticated-only connected device tracking.

## Publishing A Fork

Before pushing a public fork, run:

```bash
git status --short
git check-ignore -v .env data/auth.json data/app.db logs/compound.log odysseus.db
git grep -n -I -E "(sk-[A-Za-z0-9_-]{20,}|xox[baprs]-|AIza[0-9A-Za-z_-]{20,}|Bearer [A-Za-z0-9._~+/-]{20,})" -- . ':!static/lib/**' ':!package-lock.json'
```

Only `.env.example`, docs, source, tests, and static assets should be committed. Never commit live `.env` values, `data/` contents, local databases, uploaded files, generated media, logs, backups, auth/session files, API keys, model/provider tokens, password hashes, or personal documents.

## Reporting A Vulnerability

Please report vulnerabilities **privately** using GitHub Security Advisories (*Report a vulnerability*) if enabled, or by contacting the maintainer privately before opening any public issue. Do not post exploit code, credentials, or sensitive configuration details in public issues.

- **Expected Response:** initial acknowledgment within a few business days, followed by triage and coordinated remediation.
- **Disclosure:** details of confirmed vulnerabilities are shared publicly only after a fix is available.
