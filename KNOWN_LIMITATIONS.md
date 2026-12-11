# Known limitations

- Native live OpenAI API/model features are NOT_VERIFIED in this upgrade. The
  controlled suite proves protocol transport, isolation and selected client
  flows. It does not prove provider entitlement, image understanding, search
  results, compaction quality or extended context behavior.
- Native authentication currently uses officially issued API keys. Native OAuth
  refresh, enterprise delegated auth, AWS SigV4 and other authentication schemes
  are not implemented. ChatGPT-managed login remains on the existing App Server
  lane; its tokens are not extracted for a different endpoint.
- Runtime capability reports remain NOT_VERIFIED per provider/model/auth method.
  They do not advertise unsupported features as available. Unknown/future JSON
  fields can still pass to upstream, which returns its own protocol errors.
- No silent fallback is configured. Native inference performs one upstream
  attempt; failures and 429 do not trigger identity rotation. New stateless auto
  requests can use an eligible granted native account on the same base URL.
- Opaque state, conversation IDs, previous responses and sessions do not migrate
  across accounts/providers. Existing native session bindings keep the original
  granted account even when the key default changes. An explicit conflicting
  header, removed grant or disconnected original provider requires selecting
  the original account or starting a new session. This is intentional
  affinity enforcement, not seamless cross-identity resume.
- Native affinity survives Gateway restart, but state itself belongs to upstream
  and can expire there independently. Binding TTL is 30 days. Background work
  requires the upstream cancel endpoint; disconnect alone does not prove billing
  or background execution has stopped.
- Audio/Realtime/Live, WebRTC/SIP and Files/Uploads API are not proxied. Native
  input_file references, inline file fields and images are preserved; files must
  already be available to the same upstream identity or use an upstream-supported
  inline/URL representation. No URL is downloaded by Gateway to imitate a file.
- Native Codex model catalog requires a real upstream catalog path. Standard
  /models is not a substitute. Fixture catalog byte preservation does not prove
  every required ModelInfo field is accepted by Codex.
- Request compression is not implemented: send identity JSON. Default payload,
  SSE event and WS queue bounds are 32 MB; non-streaming responses are bounded.
  WebSocket messages/events are preserved but ping/pong is handled per hop.
- No prolonged production soak test, internet reverse-proxy round trip, visual UI
  inspection or complete native VS Code workflow was performed. CLI tests cover
  controlled text and existing tool/MCP workflows, not every IDE behavior.
- A 429 with no usable reset observation remains unknown and blocks that account
  until a verified reset/reconfiguration; quotas are never fabricated. Native
  health probes only check /models connectivity and do not certify inference quota.
- Legacy bridge limitations remain for old ChatGPT accounts: text-oriented
  mapping, reconstructed events, summary-only reasoning and ephemeral history
  replay. Native passthrough improves newly opted-in API providers; it does not
  silently change these old accounts into full Responses backends.
