# Test Report — Nexus Codex Gateway

**Date:** 2026-12-11  
**Environment:** Windows x64, Node.js v24.13.0, pnpm 12.29.0, Vitest v3.2.7

---

## 1. Build & Type-Check Verification

| Check | Scope | Result |
|---|---|---|
| `pnpm db:generate` | Prisma Client v6.19.3 | **PASSED** |
| `pnpm typecheck` | All 9 workspace packages (`config`, `shared`, `security`, `database`, `auth`, `codex-adapter`, `ui`, `api`, `worker`, `web`) | **PASSED** |
| `pnpm --filter @nexus/api build` | Fastify API TypeScript build | **PASSED** |
| `pnpm --filter @nexus/worker build` | BullMQ Worker TypeScript build | **PASSED** |
| `pnpm --filter @nexus/web build` | Next.js 15.5.29 production build (16 routes) | **PASSED** |
| `docker compose -f docker-compose.yml config -q` | Local PostgreSQL + Redis Compose syntax | **PASSED** |

---

## 2. Automated Test Suite Results (`pnpm test` / Vitest)

**Summary:** 4 test files passed, **20 / 20 tests passed** (duration: 1.52s).

| Suite | File | Type | Tests | Result |
|---|---|---|---|---|
| Security Primitives | `tests/unit/security.test.ts` | Unit | 7 | **PASSED** (AES-256-GCM encrypt/decrypt, tamper rejection, `scrypt` hashing, PKCE `S256`, secret redaction, email masking, session token SHA-256) |
| RBAC & SIWC OAuth | `tests/unit/auth-rbac.test.ts` | Unit | 4 | **PASSED** (role hierarchy, cross-account isolation, SIWC feature-flag gating, PKCE `S256` authorize URL generation) |
| Codex Adapter & Circuit Breaker | `tests/unit/codex-adapter.test.ts` | Unit (Mocked Adapter) | 5 | **PASSED** (`model/list`, streaming deltas, `AbortSignal` cancellation, simulated `RATE_LIMITED`, secret-safe error normalization, circuit breaker state transitions) |
| API Contract & Security | `tests/integration/api-contract.test.ts` | Integration (`app.inject`) | 4 | **PASSED** (`GET /health` + `X-Request-Id`, `401 UNAUTHORIZED` on private routes, `400 INVALID_REQUEST` Zod validation, OpenAPI `/docs/json`) |

---

## 3. Tests Requiring External Services or Live Credentials (Not Executed in Offline CI)

The following end-to-end scenarios are implemented in the codebase and test suite, and require live infrastructure or external OpenAI authorization to execute:
- **Playwright E2E (`tests/e2e/dashboard.spec.ts`)**: Requires running Next.js web server (`pnpm --filter @nexus/web start`) and API server with PostgreSQL & Redis.
- **Live Sign in with ChatGPT (SIWC) OAuth**: Requires an approved `SIWC_CLIENT_ID` from OpenAI (`ENABLE_LIVE_SIWC=true`) and interactive user sign-in on `auth.openai.com`.
- **Live Codex App Server (`CODEX_MODE=app-server`)**: Requires `@openai/codex` binary installed and an active ChatGPT Plus/Pro OAuth token.
- **Full DB/Redis Restart & Docker Prod Smoke Test**: Intended for execution on the target Ubuntu 22.04 VPS via `./scripts/deploy.sh` and `./scripts/healthcheck.sh`.
