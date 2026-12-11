# Changelog

## [1.0.0] - 2026-12-11
### Added
- Initial production-ready monorepo for **Nexus Codex Gateway** (`apps/web`, `apps/api`, `apps/worker`, `packages/*`).
- Dual authentication layer: application session auth (`scrypt` + HttpOnly cookies + RBAC) and official Sign in with ChatGPT (OAuth 2.0 + PKCE `S256` + JWKS verification + AES-256-GCM encrypted token storage).
- Official Codex App Server JSON-RPC 2.0 `stdio` adapter (`@nexus/codex-adapter`) with dev/test-only mock adapter.
- BullMQ + Redis request queue, per-user concurrency limits, circuit breaker, rate-limit pause/recovery, and SSE streaming.
- Next.js 15 administration dashboard & interactive Playground.
- Ubuntu 22.04 Docker Compose production stack, Nginx HTTPS reverse proxy, and lifecycle scripts.
