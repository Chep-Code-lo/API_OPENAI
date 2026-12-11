# Security Architecture & Checklist — Nexus Codex Gateway

## Implemented Security Controls

- **MCP management separation**: Dedicated random, hashed, expiring management tokens with explicit read/account-write/key-write scopes. Each request rechecks owner activation, role and revocation. Model keys and web sessions are rejected by MCP. MCP results contain only safe metadata; MCP-created model keys are encrypted in a temporary store and collected once through an owner-authenticated console endpoint. Streamable HTTP validates hosts/origins and caps tool argument elements.
- **Bounded routing and continuity**: Legacy keys remain manual. Auto routing respects per-account disabled/auth/quota/cooldown state and tries at most three candidates for transient failures before output. Provider 429 is not retried through another account. Streaming and reasoning summaries pin the request after the first emitted content; stored response chains and opaque reasoning remain on the original identity. Managed credential directory names are UUID-validated and checked for path containment before recursive cleanup.

- **Gateway API keys**: Cryptographically random keys are displayed once and stored as SHA-256 hashes, scoped to an explicit list of accounts owned by the key creator. Each request uses the default account or an authorized `X-Nexus-Account-Id`. Expiration, revocation, owner activation, ownership, and account grants are checked on every inference request. Keys cannot authenticate to the administration API. Client tool calls are returned to the client, while ephemeral backend inference threads disable shell/code-mode tools and use a read-only sandbox. Optional response history is held in memory with a short expiry and is isolated by API key and selected account.

- **Codex-managed ChatGPT connections**: Each connection uses a dedicated `CODEX_HOME` under `CODEX_WORKSPACE_ROOT/.codex-accounts/<connection-id>`. Codex owns OAuth and refresh and stores credentials locally using its file credential store. These files are sensitive and are not covered by PostgreSQL token encryption. Pending login status and cancellation are owner-only; incomplete attempts expire after 15 minutes. Disconnect removes the local credential directory. Inherited host Codex credentials and API keys are excluded from spawned processes.

- **Authenticated Encryption at Rest**: OAuth access tokens, refresh tokens, and ID tokens are encrypted using AES-256-GCM (`packages/security/src/encryption.ts`) with a 32-byte `ENCRYPTION_MASTER_KEY` and unique 12-byte random IV per secret.
- **Session & Password Security**: Passwords are hashed using `scrypt` with unique 16-byte random salts (`timingSafeEqual`). Application sessions store only SHA-256 token hashes and are issued via `HttpOnly`, `SameSite=Lax`, `Secure` (in production) cookies.
- **Production Guardrails**: `loadConfig` (`packages/config`) and `MockCodexAdapter` (`packages/codex-adapter`) throw immediately if `NODE_ENV=production` is combined with `CODEX_MODE=mock` or default encryption/session secrets.
- **OAuth PKCE & State Validation**: SIWC OAuth uses `S256` PKCE, cryptographic `state`, `nonce`, and JWKS `RS256` ID token verification.
- **Per-User Entitlement & Workspace Isolation**: Cross-account Codex execution is strictly forbidden (`account.ownerId === actorId`). Each thread runs in an isolated workspace directory (`CODEX_WORKSPACE_ROOT/<userId>/<accountId>`), and sensitive gateway environment variables are stripped from Codex child processes.
- **Headless Approval Safety**: `commandExecution/requestApproval` and `fileChange/requestApproval` from Codex App Server are declined by default in headless gateway mode.
- **HTTP Security & Rate Limiting**: `@fastify/helmet` CSP headers, strict CORS origin, `@fastify/rate-limit` (120 req/min), Zod input validation, and secret redaction in logs and error responses.
- **Container Hardening**: Non-root users (`nexus`, `nextjs`) in all production Docker images; Docker socket is never mounted into any service.

## Production Security Checklist
- [ ] `NODE_ENV=production` and `CODEX_MODE=app-server`
- [ ] Unique 64-hex `ENCRYPTION_MASTER_KEY` generated via `openssl rand -hex 32`
- [ ] Unique `SESSION_SECRET`, `POSTGRES_PASSWORD`, and `REDIS_PASSWORD`
- [ ] `COOKIE_SECURE=true` behind HTTPS Nginx reverse proxy
- [ ] UFW firewall allowing only ports 22, 80, 443
- [ ] Automated PostgreSQL backups configured via `scripts/backup.sh`
