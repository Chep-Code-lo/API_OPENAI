# System Architecture — Nexus Codex Gateway

## 1. High-Level Monorepo Layout

```
nexus-codex-gateway/
├── apps/
│   ├── web/          # Next.js 15 App Router Dashboard & Playground
│   ├── api/          # Fastify 5 REST + SSE Gateway API
│   └── worker/       # BullMQ background worker & rate-limit recovery
├── packages/
│   ├── auth/         # App session auth, RBAC, SIWC OAuth + PKCE + JWKS
│   ├── codex-adapter/# Codex App Server JSON-RPC 2.0 stdio transport & mock
│   ├── config/       # Zod-validated environment configuration
│   ├── database/     # Prisma schema, migrations, client singleton
│   ├── security/     # AES-256-GCM, scrypt, PKCE, secret redaction
│   ├── shared/       # Shared enums, structured errors, Zod DTOs
│   └── ui/           # Shared Tailwind class utilities
├── infrastructure/
│   ├── docker/       # Non-root multi-stage Dockerfiles
│   └── nginx/        # TLS reverse proxy with SSE buffering disabled
└── scripts/          # Ubuntu 22.04 VPS install, deploy, backup, restore
```

## 2. Authentication & Isolation Architecture

1. **Application Layer**:
   - Passwords hashed with `scrypt` (unique 16-byte salt per user).
   - Sessions stored as SHA-256 hashes in `ApplicationSession` and delivered via `HttpOnly`, `SameSite=Lax` cookies.
   - RBAC (`OWNER > ADMIN > MEMBER > VIEWER`).
2. **ChatGPT SIWC Layer**:
   - Each `CodexAccount` belongs to a single `ownerId` (`User`).
   - OAuth access/refresh/ID tokens are encrypted with AES-256-GCM using `ENCRYPTION_MASTER_KEY` in `OAuthConnection`.
   - Cross-account execution is strictly blocked at the service layer (`account.ownerId === actorId`).

## 3. Codex App Server Execution Flow

1. Client calls `POST /api/v1/threads/:id/turns?stream=true` (`Accept: text/event-stream`).
2. API validates session, ownership, circuit breaker state, and per-user concurrency slot.
3. API decrypts the owner's OAuth token (refreshing if expired) and launches/reuses `codex app-server --listen stdio://` inside an isolated workspace directory (`CODEX_WORKSPACE_ROOT/<userId>/<accountId>`).
4. Sensitive gateway env vars (`ENCRYPTION_MASTER_KEY`, `SESSION_SECRET`, `DATABASE_URL`, `REDIS_URL`) are stripped from the child process environment.
5. JSON-RPC notifications (`item/delta`, `turn/completed`, `account/rateLimits/updated`) are normalized into SSE events.
6. On `RATE_LIMITED`, the account is marked `RATE_LIMITED`, queued jobs are paused (`PAUSED_RATE_LIMIT`), and the owner is notified. The worker automatically resumes eligible jobs once `rateLimitResetAt` passes.
