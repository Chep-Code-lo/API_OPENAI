# Protocol coverage

| Endpoint/transport | Native provider | Legacy account |
|---|---|---|
| POST /v1/responses | Original JSON bytes, status/body/metadata; SSE bytes | Existing bridge |
| POST /v1/responses/compact | Native passthrough | 501 |
| GET /v1/models | Native model list unchanged; no invented capability defaults | Existing adapter discovery |
| GET /v1/codex/models | Explicit relative modelCatalogPath only; otherwise 501 | 501 |
| GET /v1/responses (Upgrade) | Native WebSocket relay; pinned connection | Policy error / close |
| GET /v1/responses/:id | Bound response only, native upstream | No new legacy implementation |
| DELETE /v1/responses/:id | Bound response only, native upstream | No new legacy implementation |
| POST /v1/responses/:id/cancel | Bound response only, native upstream | Existing turn cancel remains separate |
| POST /v1/chat/completions | Explicit unsupported conversion error | Existing bridge |
| POST /mcp | Management Streamable HTTP, separate token | Same control plane |
| /v1/audio/*, /v1/realtime, /v1/live, /v1/files upload | UNSUPPORTED | UNSUPPORTED |

Native request bodies remain byte-for-byte identical, including unknown JSON
fields, multimodal payload, tool definitions, parallel calls, citations, encrypted
reasoning, compaction/configuration items and usage. Gateway does not interpret
or reconstruct private reasoning. JSON is parsed separately only for affinity.
Invalid/prototype-poisoning JSON is rejected by Fastify's secure parser.

SSE forwarding preserves event names, data, order and unknown event bytes. An
observer records response IDs without altering output. Incomplete upstream
streams are terminated, never converted into synthetic completed responses.
WebSocket forwards text/binary frames and unknown events. Protocol ping/pong is
handled independently on each connection by the WebSocket implementation.

HTTP connection failure, timeout and upstream redirects receive explicit errors.
Upstream non-redirect HTTP errors and their response bodies are preserved. No
inference retry or cross-account failover occurs in the native lane. Automatic
selection can choose a healthy granted native account on the same base URL for a
new stateless request; continuations, opaque state and sessions remain pinned.

Protocol headers include OpenAI-/X-OpenAI-/X-Codex- extensions, session-id,
thread-id, originator, version, user-agent and cache validation. Hop-by-hop
headers, client Authorization/cookies and upstream Set-Cookie are not relayed.
Gateway substitutes the selected provider's encrypted API credential.

Current limits: identity JSON request encoding; default 32 MB body/event/WS queue
limit; non-streaming response inspection bounded to that size; default HTTP
timeout 300 seconds; WS lifetime at most 60 minutes. A WebSocket disconnect never
means background work was cancelled successfully. Separate cancel endpoint only
has the semantics provided by upstream.

The Codex-native model catalog is a different schema from standard OpenAI
`/models`. Configure `modelCatalogPath` only when upstream actually exposes one.
The proxy preserves that body and never fabricates model metadata to satisfy
Codex. Catalog schema acceptance by the installed CLI remains NOT_VERIFIED.
