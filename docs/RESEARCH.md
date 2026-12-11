# Official Documentation Research — Nexus Codex Gateway

**Date:** 2026-12-11  
**Target Stack:** OpenAI Codex App Server (`@openai/codex`) & Sign in with ChatGPT (SIWC)

---

## 1. Executive Summary

Nexus Codex Gateway integrates two official OpenAI mechanisms:
1. **Sign in with ChatGPT (SIWC)** — OAuth 2.0 + OpenID Connect (OIDC) with PKCE (`S256`) for authenticating ChatGPT subscribers and obtaining scoped access tokens tied to their eligible ChatGPT subscription plan (Plus / Pro), without requiring OpenAI API keys or additional API credits.
2. **Codex App Server** (`codex app-server --listen stdio://`, distributed via `@openai/codex`, latest observed `0.175.0`) — a bidirectional JSON-RPC 2.0 agent runtime over newline-delimited JSON (`stdio`) or experimental WebSocket.

Because SIWC plan-usage token sharing is subject to preview limitations and/or OAuth client registration requirements, Nexus Codex Gateway implements live SIWC OAuth and live Codex App Server integration behind explicit configuration and feature flags (`ENABLE_LIVE_SIWC`, `CODEX_MODE=app-server|mock`), and never silently falls back to mock responses in production.

---

## 2. Sign in with ChatGPT (SIWC) & OAuth Flows

### 2.1 Discovery & Endpoints
- **OIDC Discovery:** `https://auth.openai.com/.well-known/openid-configuration`
- **JWKS URI:** `https://auth.openai.com/.well-known/jwks.json` (RS256 ID token verification)
- **Authorization Endpoint:** `https://auth.openai.com/api/accounts/authorize`
- **Token Endpoint:** `https://auth.openai.com/api/accounts/oauth/token`

### 2.2 Supported OAuth Flows
- **OAuth 2.0 Authorization Code Flow with PKCE (`S256`)** and OIDC (`state`, `nonce`, `code_challenge`, `code_challenge_method=S256`).
- **Identity-Only Scopes:** `openid profile email`
- **Plan-Usage / Open-Source Direct Scopes:** `offline_access resource.invoke chatgpt.tokens.use.direct` paired with `resource=https://api.openai.com/v1`.

### 2.3 OAuth Application Registration Requirements
- **Registered Client:** Standard web/app integrations register an OAuth application with OpenAI to obtain a `client_id` (typically `oaiapp_...`) and configure allowed `redirect_uri` values.
- **Open-Source / Dynamic Agent Flow:** Local/open-source companion tools can use `client_id=dynamic_agent_client` with a persisted, unique `ext_agent_host_id` per host environment.
- **Feature Flagging:** If a deployment does not yet have an approved `SIWC_CLIENT_ID` or preview approval for production web redirect URIs, the SIWC OAuth flow is gated by `ENABLE_LIVE_SIWC=true` and clearly surfaces configuration status in the UI and API.

### 2.4 Token Lifecycle & Refresh
- **ID Token:** Signed JWT (`RS256`) verified against OpenAI JWKS (`iss`, `aud`, `exp`, `nonce`, `sub`).
- **Access Token:** Short-lived (typically ~1 hour), passed to the Codex App Server or authenticated endpoints.
- **Refresh Token:** Longer-lived (typically ~30 days, rotated on each refresh) issued when `offline_access` is granted.
- **App Server Refresh:** When the Codex App Server encounters token expiry, it can emit a server-to-client JSON-RPC request `account/chatgptAuthTokens/refresh` so the gateway can supply a newly refreshed access token (or restart/re-inject credentials as required).

---

## 3. Eligible ChatGPT Subscription Plans

- **Eligible for Plan Usage (BYOS):** Active **ChatGPT Plus** and **ChatGPT Pro** subscriptions.
- **User Guardrails:** Subscribers control weekly usage caps for third-party / companion apps in their ChatGPT account settings.
- **No Credential Pooling:** Each authorization belongs strictly to its authenticated user. Nexus Codex Gateway enforces per-user ownership, never pools personal OAuth credentials across users, and never rotates identities to bypass rate limits.

---

## 4. Codex App Server Protocol (`codex app-server`)

### 4.1 Transport & Lifecycle
- **Command:** `codex app-server --listen stdio://` (from `@openai/codex`).
- **Protocol:** Bidirectional JSON-RPC 2.0 over newline-delimited JSON (`stdio`), or experimental WebSocket.
- **Handshake:**
  1. Client sends `initialize` request (client metadata, capabilities, version).
  2. Client sends `initialized` notification.

### 4.2 Supported Authentication Methods
- `chatgpt` / `chatgptAuthTokens` (externally managed SIWC OAuth access tokens)
- `apikey` (standard API key — **not used** by Nexus Codex Gateway's subscription model)
- `agentIdentity` (when applicable)

### 4.3 Core RPC Methods (Client → Server)
| Category | Method | Purpose |
|---|---|---|
| Handshake | `initialize`, `initialized` | Session capability negotiation |
| Models | `model/list` | List available models (`includeHidden` optional) |
| Threads | `thread/start` | Start a new persistent thread (`threadId`) |
| Threads | `thread/resume` | Reconnect to an existing thread on disk |
| Threads | `thread/fork` | Clone an existing thread |
| Threads | `thread/read` | Fetch thread metadata and turn history |
| Threads | `thread/list` | List available threads |
| Turns | `turn/start` | Execute a user prompt turn inside a thread |
| Turns | `turn/interrupt` | Cancel an active turn (`status: "interrupted"`) |
| Account | `account/usage/read` | Read account token-activity summaries |
| Account | `account/rateLimitResetCredit/consume` | Consume earned reset credit with idempotency key |

### 4.4 Server-Initiated Notifications & Requests (Server → Client)
- **Notifications:**
  - `item/started`, `item/completed` (reasoning, tool calls, file reads, text deltas)
  - `turn/completed` (final turn status)
  - `account/updated` (auth mode & plan type updates)
  - `account/rateLimits/updated` (rate-limit state changes)
- **Server Requests (requiring client response):**
  - `account/chatgptAuthTokens/refresh` (request fresh OAuth access token)
  - Approval requests for `commandExecution` and `fileChange` (enforced via workspace isolation & explicit approval controls)

---

## 5. Streaming, Models, and Usage Limitations

### 5.1 Streaming Protocols
- **Codex App Server ↔ Gateway:** JSON-RPC 2.0 notifications over `stdio`.
- **Gateway ↔ Browser UI:** Server-Sent Events (`text/event-stream`) over HTTPS, normalized into typed gateway events (`turn.started`, `item.delta`, `item.completed`, `turn.completed`, `turn.error`, `rate_limit`).

### 5.2 Models
- Models are queried dynamically via `model/list` for each authorized account/session. Availability depends on the user's ChatGPT subscription tier and OpenAI's server-side model entitlements.

### 5.3 Preview Limitations & Rate-Limit Visibility
- Direct Responses API calls using SIWC tokens require `"store": false` and `"stream": true`.
- During preview, companion apps may not always receive exact remaining quota percentages or reset timestamps from backend endpoints.
- **Policy:** Whenever quota percentages, reset timestamps, or plan metadata are not exposed by the official interface, Nexus Codex Gateway records and displays `UNKNOWN` or `UNAVAILABLE` and never fabricates numbers.

---

## 6. Licensing & Deployment Restrictions

- Each user must authorize their own eligible ChatGPT account via official SIWC OAuth.
- Credentials are encrypted at rest (AES-256-GCM) and never exposed to frontend responses, logs, or browser storage.
- Workspaces are isolated per user/session; host-level arbitrary command execution is disabled on public routes, and Docker sockets are never mounted into public-facing containers.
