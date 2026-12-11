# Security review

Review date: 2026-12-11. Scope: implementation review and controlled integration
tests, not an independent penetration test or a compliance certification.

## Credential boundaries

Gateway inference keys remain SHA-256 hashes and scoped account grants. New
native upstream API keys are encrypted using the existing master key; safe DTOs
exclude the ciphertext and plaintext. Web console inputs are password fields,
cleared after save; no localStorage or credential-returning GET endpoint.
Credential rotation is an explicit owner action. Native OAuth refresh has not
been invented or implemented; existing ChatGPT OAuth remains owned by Codex.

MCP uses its existing separate hashed management token, expiry and scopes.
Provider creation/rotation remains web-console-only. MCP reads safe provider,
account and session metadata, never auth.json, environment secrets, API keys,
access/refresh tokens or encrypted reasoning. Existing one-time model-key
collection remains on the authenticated console.

Provider URLs are checked at configuration and use against administrator-owned
exact HTTPS origins. Production does not allow HTTP loopback; test-only loopback
requires NODE_ENV=test and an explicit allowlist. No URL credentials, query or
fragment in base URLs; catalog paths are restricted relative paths. Redirects are
refused to prevent bearer-token forwarding to another host. DNS and the approved
HTTPS upstream remain trusted boundaries; administrators must not allow
attacker-controlled origins.

## Authorization and state

All providers are owned through a CodexAccount and current user's grants. A
client cannot select another user's account or arbitrary provider URL. Session
bindings are scoped to exact Gateway key and account and persist across API
restart. NativeSession stores hashes of external IDs, no transcript or opaque
state. Bindings expire after 30 days; cleanup runs hourly and database foreign
keys cascade when keys/accounts are removed. Revoked keys are excluded from MCP
session listing; normal auth rejects new inference requests.

WebSocket handshake uses normal Gateway bearer auth. Each client frame rechecks
key validity, user activity, account grants, disablement and health. Rate-limit
errors do not rotate identities. Frames and buffers have bounded payload/queue
sizes, per-user connection limits and a one-hour lifetime. Closing downstream
closes upstream. Already running HTTP work is not retroactively invalidated by
a key rotation; new requests must authenticate again.

Opaque reasoning, conversation IDs and compaction cannot be silently moved among
accounts/providers. Unknown previous_response_id is rejected, even if upstream
might know it outside Gateway. Resume requires the original granted account/key.
No automatic fallback changes authentication method or calls ChatGPT backend
using extracted account tokens.

## Logs, policies and evidence

Request logs contain route/status/timing and authenticated owner; native proxy
does not log request bodies, raw response events or secrets. Observed health
contains status/time and numeric rate-limit header values. Transport errors use
generic messages instead of potentially credential-bearing fetch errors.

Codex's client sandbox and approval configuration were not changed. CLI tests
use temporary CODEX_HOME, ephemeral sessions and a read-only sandbox. The legacy
headless bridge continues declining host approval requests as before.

Tests cover foreign owner access, SSRF origins, redirects, no secrets in MCP,
one-time collection, token scopes/expiry/revocation, WS revocation and affinity
isolation. Production dependency audit: 0 reported vulnerabilities at the run
recorded in TEST_RESULTS.md. Nginx syntax validated with a temporary test
certificate; deployed TLS/access controls are not an end-to-end internet audit.

Residual limitations: upstream/model live behavior unverified; no native OAuth
renewal; no semantic guarantee for cross-provider encrypted state; no file upload
service; no prolonged load/soak test. See KNOWN_LIMITATIONS.md.
