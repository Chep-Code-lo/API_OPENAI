# Server-managed recovery

Use the Gateway URL, Gateway key and a model returned by the configured provider. MCP and the PowerShell launcher are optional. Open **Sessions → Recovery checkpoints** on the Dashboard to inspect a failed turn.

## What the server observes

HTTP Responses and Chat Completions requests that pass Gateway-key authentication can create checkpoints. App Server turns and bounded native JSON/SSE completion events supply output when available. A session is scoped to the owner and the exact key. Thread/session headers group requests across turns. An observed previous response can link a new request to its recorded parent. Without reliable identifiers the server creates an independent checkpoint group. A request made before account selection can have no observed account or transport.

A checkpoint records bounded, redacted visible text and observed client tool calls/results. It retains at most the last 32 input items inspected and 12 text fragments per turn. History returned by the context endpoint covers up to 16 retained versions. Summaries are public summaries only. Client tool calls are pending until the client supplies a result. A returned result does not prove that an external mutation succeeded. No filesystem or terminal access is inferred. With explicit `store:false` only metadata is retained.

Payloads are encrypted using the existing master key. Session and response references are keyed hashes. The PostgreSQL table uses scoped idempotency, a 24-hour TTL, a global 2,048-row limit and bounded write concurrency. Checkpoint creation is best effort under overload or database outage. The checkpoint ID is returned on supported pre-stream failures only after a successful commit. A stream failure may supply the ID in its failure event. Restarting the API preserves committed checkpoints. Context is deliberately partial and should be reviewed before passing it to a new session.

## Management API

Use the authenticated Dashboard origin. `GET /api/v1/recovery/checkpoints?offset=0` returns up to 25 records for the current owner. `GET /api/v1/recovery/checkpoints/{id}/context` returns the retained context and tool observations under the same authorization. Public inference keys and MCP read tokens do not grant access to these management endpoints.

## Recovery boundaries

A 409 can indicate conflicting state or removal of a grant for the original account. Restoring the grant can allow the original session to resume if its upstream state and quota are still valid. Rustponses replay rejection comes from the upstream service. Native recovery can retry once with authorized full retained input on a verified origin before output. Eligible native transcripts survive API restart in a separate encrypted PostgreSQL table. A successful response publishes one immutable generation. Parent-linked deltas have a maximum depth of seven, with up to 64 generations retained for 24 hours. Missing parents disable replay. The visible Dashboard progress checkpoint remains partial. For an explicitly stored Responses turn, the Bridge can also reload a verified text and client-tool chain from PostgreSQL on the original account. This requires a confirmed completion, evidence of zero hidden reasoning, matching request parameters, and matching tool results. The Bridge injects supported history into a fresh App Server thread. Its persisted transcript cannot restore an upstream terminal or hosted tool. Neither transport can transfer opaque reasoning to another account.

A new client session is required when the old upstream state cannot be resumed safely. In the existing CLI, start a fresh chat in the same directory, paste the reviewed objective, progress and pending work from Sessions, and ask Codex to inspect current files. Do not repeat operations whose outcomes are uncertain. No launcher is required. HTTP 429 does not trigger automatic cross-account continuation. WebSocket uses the existing affinity and authorization path; checkpoint capture in this release covers HTTP and SSE. A failed or incomplete attempt is never evidence of successful recovery.
