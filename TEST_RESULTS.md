# Test results

Codex-api follow-up: **94/94 tests passed in 13 files**. Four new regression
cases cover developer additional_tools, stored continuation, malformed-item
errors and tool_choice=none. API build passed. The user's actual codex-api
wrapper/profile completed a read-only ephemeral CLI turn using gpt-5.6-luna,
with final assistant text NEXUS_CLIENT_OK and turn.completed. Secrets were not
included in the diagnostic input-shape capture or result summary.

Follow-up model discovery fix: the full suite was rerun with the official pinned
Codex 0.166.0: **90 tests passed in 13 files**, including two new bundled-binary
resolution/backward-compatibility tests. Build and production audit passed (0
reported vulnerabilities). Existing baseline results below remain historical.
Real App Server text inference succeeded for both gpt-6.2-sol and gpt-6.2-astra,
with 6 streaming deltas each. Native API semantic capabilities remain unverified.

Test date: 2026-12-11. Environment: independent staging PostgreSQL/Redis on
15432/16379, mock Codex adapter, controlled native HTTP/WS upstream, Codex CLI
0.165.0. Tests create and clean their own users/accounts/keys. Live database and
ChatGPT credentials are not used by this regression suite.

## Commands

```powershell
$env:RUN_GATEWAY_DB_TESTS = 'true'
pnpm exec node --env-file=.env node_modules/vitest/vitest.mjs run
pnpm build
pnpm audit --prod --json
pnpm exec node --env-file=.env scripts/verify-public-build.mjs
```

Final result: **88 tests passed across 12 files** (65 prior tests, 21 native
compatibility cases and 2 native reset-window unit tests). Repository build and
production dependency audit passed; audit reported zero vulnerabilities.
Final deployment smoke status is recorded in FINAL_STATUS.md.
The public-build check verifies that the configured API URL is embedded and
selected private environment values are absent from browser chunks; no secret
value is printed.

## Native evidence

Source: `tests/integration/native-compatibility.test.ts`.

| Scenario | Assertions beyond HTTP status | Result scope |
|---|---|---|
| Direct vs proxy text | Body equality, future fields, usage, selected credential | PASS fixture |
| JSON precision | Raw body equality including integer beyond JS safe range | PASS fixture |
| Image/file | Structured attachment and image tool output equality | PASS transport only |
| Search/tools | Tool arrays, multiple calls/outputs, citation object preserved | PASS transport only |
| Reasoning | Unknown reasoning settings and encrypted items retained; unpinned opaque rejected | PASS transport/isolation |
| SSE | Exact byte equality, unknown event preserved, order and limit headers | PASS fixture |
| Manual compact | Exact native compact output; encrypted window unchanged | PASS transport only |
| Automatic compact | context_management and compact items forwarded | PARTIAL, threshold not exercised |
| Catalog | Configured native body equality, no catalog returns 501 | PARTIAL, CLI schema acceptance unverified |
| Session resume | New manager instance reads DB binding; wrong account/key rejected; no raw external ID stored | PASS local persistence/isolation |
| Rate limit | 429 body fields and Retry-After preserved; exactly one upstream attempt | PASS fixture |
| Credential renewal | 401 marks reauth, explicit key rotation restores new HTTP requests | PARTIAL, no native OAuth test |
| Network break | Partial content retained, read rejects, no completed event/retry | PASS fixture |
| Cancellation | Aborting client closes upstream socket | PASS transport; billing cancellation unverified |
| WebSocket | Direct/proxy event byte comparison, multimodal payload equality | PASS fixture |
| Revocation | Active WS new request rejected with 1008 and no new upstream call | PASS local authorization |
| MCP | Official SDK discovers all requested tools; outputs contain no upstream secret | PASS controlled suite |
| Codex CLI comparison | Installed unmodified CLI direct and via Gateway, same expected final text, exit 0 | PASS controlled text workflow |
| CLI command tool round trip | Both direct/proxy preserve policy rejection as function_call_output and continue | PARTIAL: execution blocked by Codex policy; no policy bypass |

Existing tests additionally exercise MCP and model provider together, client-side
tool execution, legacy manual/auto routing, quota preflight, auth failures,
reasoning summaries and no failover after partial output. Native reset unit tests
cover Retry-After dates, compound window durations and unknown reset values.
Mixed native/legacy grants are regression-tested to keep automatic selection
within the selected adapter family; API credentials are not misclassified as OAuth.

Native model semantic tests remain NOT_VERIFIED: visual understanding, real web
search/citation correctness, token-threshold auto-compaction, long conversation
quality, live tool execution, production WebSocket/resume and native OAuth
refresh. Audio/Realtime is UNSUPPORTED. A fixture echo is not evidence that a
real model understands an image or that an account is entitled to search.

Before native development, a harmless existing App Server account smoke returned
`NEXUS_SMOKE_OK` with six text deltas from the configured real model. This proves
that legacy inference worked at that point; it does not validate native API
features or the whole Codex experience.
After the local upgrade, the same harmless real-account smoke succeeded again
with six streaming deltas. Two existing ChatGPT accounts remained connected.

The staged production browser bundle check inspected 37 JS chunks: expected API
URL present, selected private .env values absent. After local dev pages compiled,
the local browser chunks passed the same checks. A check immediately after dev
startup found only three bootstrap chunks and no compiled API URL; rerunning
after the pages compiled passed. This was not a secret leak or a production
native-inference verification.

Nginx configuration: `nginx:1.28.0-alpine nginx -t`, actual checked-in config,
temporary self-signed cert and local host aliases: PASS syntax. Existing
`listen ... http2` syntax emits a deprecation warning. No claim of internet TLS
or long-running reverse-proxy verification.
