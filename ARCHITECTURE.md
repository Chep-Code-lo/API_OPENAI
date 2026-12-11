# Hybrid Gateway architecture

Ngày đánh giá: 2026-12-11. Codex CLI kiểm thử: `0.165.0`.

Gateway giữ vai trò model provider chính. MCP là control plane độc lập, không
nằm trên đường inference. Không fork, patch client hoặc thay cấu hình Codex cá nhân.

```mermaid
flowchart TD
  C[Codex CLI / VS Code] --> A[Gateway model API key authentication]
  A --> P[Provider Manager + Account Manager]
  P --> N[Native Responses Proxy HTTP / SSE / WebSocket]
  P --> B[App Server Adapter compatibility branch]
  N --> U[Approved official API upstream]
  B --> S[Codex-managed ChatGPT login]
  N --> SM[Persistent Session Manager]
  P --> CR[Capability Registry: provider + model + authentication]
  N --> M[Monitoring and observed rate-limit state]
  C --> MCP[MCP Management Server /mcp]
  MCP --> P
  W[Web console] --> AM[Authentication Manager / encrypted credentials]
  AM --> P
```

## Components

| Thành phần | Source | Trách nhiệm |
|---|---|---|
| Native proxy | `apps/api/src/services/native/responses-proxy.ts` | Giữ nguyên byte JSON, response body, SSE và metadata; không dùng bridge |
| WebSocket proxy | `native/websocket-proxy.ts` | Kết nối pinned, frame forwarding, giới hạn queue, hủy/đóng, kiểm tra quyền mỗi message |
| Provider Manager | `native/provider-manager.ts` | Chọn backend từ account đã cấp quyền; không đổi provider/auth của phiên |
| Account Manager | `native/account-manager.ts`, `services/account-service.ts` | Quản lý native credential, discover models và nhánh OAuth cũ |
| Session Manager | `native/session-manager.ts` | Lưu hash của external identifiers, scope theo key/account, TTL 30 ngày |
| Capability Registry | `native/capability-registry.ts` | Phân biệt transport coverage và bằng chứng provider/model thật |
| Authentication Manager | `native/authentication-manager.ts`, existing auth middleware | Gateway key riêng; upstream API key mã hóa, allowlist origin, không chuyển cookie |
| MCP Management | `routes/mcp.ts` | Token và quyền riêng; công cụ quản lý, không trả credentials |
| Monitoring | `native/monitoring.ts`, global request logging | HTTP status, reset windows, latency; không lưu prompt hoặc raw reasoning trong log |
| Legacy adapter | `services/responses-bridge.ts`, `packages/codex-adapter` | Giữ đường App Server cho account/config cũ |

Đường `POST /v1/responses` xác thực key hiện tại, nhận diện native account trước
khi chạy parser/validator của bridge. Parser native giữ bản byte gốc; bản JSON
đã parse chỉ dùng kiểm tra affinity. Unknown JSON fields và số vượt độ chính xác
JavaScript vẫn đi nguyên dạng tới upstream. HTTP/SSE và WebSocket không đi qua
Chat Completions. Native key gọi Chat Completions nhận lỗi rõ ràng.

## Vì sao bridge cũ thiếu tính năng

| Tính năng | Gateway hiện hữu | App Server / upstream |
|---|---|---|
| Ảnh | `compatible.ts` chỉ chấp nhận text content; `historyItems` đổi content sang text | Protocol App Server chính thức có image/local-image và image tool result; không thể kết luận App Server không hỗ trợ ảnh |
| File | Bridge không có mapping Responses file items | API native nhận file input theo quyền của upstream; Gateway chưa proxy upload Files API |
| Search | `clientTools` chỉ nhận function/custom; response dựng lại không giữ web-search/citations | Codex và Responses có protocol search; entitlement/provider quyết định thực thi |
| Compaction | Thread ephemeral và history replay không có hợp đồng chuyển opaque state về client | App Server có `thread/compact/start`; Responses có compact riêng. Hai trạng thái này không mặc nhiên hoán đổi được |
| Reasoning | Bridge chỉ xuất summary, không tạo encrypted state | Native giữ nguyên reasoning items mà upstream cung cấp |
| Audio | Không có media transport và không map event/audio | Có Audio/Realtime/Live APIs riêng; không coi Responses WebSocket là audio session |

Các dependency của bridge còn lại: thread/playground routes, queue worker,
account/model sync cho ChatGPT-managed account và nhánh Responses/Chat
Completions cũ. Native provider không gọi `createResponseRunner` hay App Server.

## Source đối chiếu

Đã checkout read-only mã nguồn `openai/codex` tại commit
`0a6b8355dbfc9a9b2de6e5754051211cd02b64ec` trong thư mục ngoài repository.
Không sửa hoặc build lại client. Các điểm đối chiếu chính:

- [Provider config và các base URL/auth riêng](https://github.com/openai/codex/blob/0a6b8355dbfc9a9b2de6e5754051211cd02b64ec/codex-rs/model-provider-info/src/lib.rs).
- [HTTP Responses client](https://github.com/openai/codex/blob/0a6b8355dbfc9a9b2de6e5754051211cd02b64ec/codex-rs/codex-api/src/endpoint/responses.rs), `requests/headers.rs`, `endpoint/models.rs`, `endpoint/responses_websocket`.
- [Responses protocol items](https://github.com/openai/codex/blob/0a6b8355dbfc9a9b2de6e5754051211cd02b64ec/codex-rs/protocol/src/models.rs), App Server `protocol/common.rs` và `protocol/event_mapping.rs`.
- [OpenAI WebSocket mode](https://developers.openai.com/api/docs/guides/websocket-mode), [Compaction](https://developers.openai.com/api/docs/guides/compaction), [Audio APIs](https://developers.openai.com/api/docs/guides/audio).

Source review tập trung entrypoints, routes, services, adapters, database schema,
worker, auth/security, UI, deployment configs và tests. Chi tiết kiểm thử và những
phần chưa xác minh nằm trong các báo cáo đi kèm; đây không phải chứng nhận audit độc lập.
