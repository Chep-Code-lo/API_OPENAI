# REST API Reference — Nexus Codex Gateway

Base URL: `https://<your-domain>` (Local: `http://localhost:4000`)  
Interactive OpenAPI / Swagger UI: `GET /docs`  
OpenAPI JSON Specification: `GET /docs/json`

## API key và kết nối Codex CLI / VS Code

Hybrid native provider được quản lý tại `GET/POST /api/v1/providers`,
`PATCH /api/v1/providers/:id`, `POST /api/v1/providers/:id/health` và trang
`/providers`. Native `/v1/responses`, compact, WebSocket và model catalog không
đi qua App Server Bridge. Xem [protocol coverage](../PROTOCOL_COVERAGE.md).
Các giới hạn cầu nối App Server bên dưới áp dụng cho account ChatGPT cũ.

Trang quản trị **API Keys** (`/api-keys`) cho phép chọn tài khoản ChatGPT của
chính người đăng nhập, chọn nhiều tài khoản dùng chung một key, chọn hạn dùng và thu hồi key. Key đầy đủ chỉ
được trả về một lần khi tạo; PostgreSQL lưu SHA-256 và tiền tố nhận diện. Key do
MCP tạo có bản mã tạm tối đa 10 phút để chủ key nhận một lần qua console.
Key không dùng được để đăng nhập hoặc quản trị Gateway.

MCP quản lý, manual/auto routing, quota và reasoning summaries được mô tả tại
[MCP.md](MCP.md). Các key cũ vẫn mặc định dùng manual routing. Key mới hoặc
PATCH quyền có thể gửi `routingMode: "manual" | "auto"`.

- `GET /api/v1/api-keys` — danh sách key của người dùng và Base URL.
- `POST /api/v1/api-keys` — `{ name, accountIds: string[], accountId?: string, expiresInDays?: number | null }`. `accountId` là tài khoản mặc định; nếu bỏ trống, dùng phần tử đầu trong `accountIds`. Client cũ vẫn có thể chỉ gửi `accountId`.
- `PATCH /api/v1/api-keys/:id/accounts` — `{ accountIds: string[], accountId: string }`. Cập nhật tài khoản và mặc định, giữ nguyên key.
- `DELETE /api/v1/api-keys/:id` — thu hồi key của chính người dùng.
- `POST /api/v1/api-keys/:id/reveal` — nhận một lần key do MCP tạo, trong 10 phút; chỉ phiên web của chủ key được dùng.
- `POST /api/v1/accounts/:id/quota` — đọc và lưu quota do provider báo cho tài khoản của mình.
- `GET/POST /api/v1/mcp/tokens`, `DELETE /api/v1/mcp/tokens/:id` — quản lý token MCP từ phiên web.
- `POST /mcp` — MCP Streamable HTTP, Bearer management token riêng.

Các endpoint trên dùng phiên đăng nhập quản trị. Các endpoint dưới chỉ chấp
nhận `Authorization: Bearer sk-nexus-...`:

- `GET /v1/models` — model của tài khoản được chọn cho yêu cầu.
- `POST /v1/responses` — Responses JSON hoặc SSE cho Codex.
- `POST /v1/chat/completions` — Chat Completions JSON hoặc SSE.

Base URL local: `http://localhost:4000/v1`. Base URL hiển thị trên dashboard được
tạo từ `API_URL` trong `.env`. Để dùng từ máy khác, cấu hình địa chỉ máy chủ có
thể truy cập được; dùng HTTPS khi triển khai qua Internet. Nginx production đã
chuyển `/v1/` tới API và tắt buffering cho SSE.

Một key có thể cấp quyền cho nhiều tài khoản thuộc cùng chủ sở hữu. Mỗi yêu
cầu dùng đúng một tài khoản: ở chế độ manual, mặc định là `accountId` của key; để chọn tài khoản
khác trong danh sách được cấp, gửi header `X-Nexus-Account-Id: <account-uuid>`.
Header này áp dụng cho cả `/models`, `/responses` và `/chat/completions`.
Phản hồi trả lại `X-Nexus-Account-Id` để nhận diện tài khoản đã chọn. Gateway
trả lỗi của tài khoản đã chọn khi gặp giới hạn, không tự thay tài khoản cho
yêu cầu đó. Chế độ auto có thể chọn tài khoản đủ điều kiện và failover khi lỗi
tạm thời xảy ra trước output; chi tiết tại [MCP.md](MCP.md).
Muốn tiếp tục một `previous_response_id`, dùng cùng tài khoản.

Trên trang **API Keys**, chọn **Sửa tài khoản** để thêm/bớt tài khoản cho key
cũ. Ở phần cấu hình Codex, chọn tài khoản để thêm header định tuyến vào mẫu:

```toml
http_headers = { "X-Nexus-Account-Id" = "<ACCOUNT_UUID>" }
```

Đặt dòng này bên trong `[model_providers.nexus]`. Bỏ header để dùng mặc định.

Thêm vào cấu hình người dùng `~/.codex/config.toml` (Windows:
`%USERPROFILE%\.codex\config.toml`), chọn model thực tế từ `/v1/models`:

```toml
model_provider = "nexus"
model = "<MODEL_ID>"
web_search = "disabled"

[model_providers.nexus]
name = "Nexus Codex Gateway"
base_url = "http://localhost:4000/v1"
wire_api = "responses"
env_key = "NEXUS_API_KEY"
requires_openai_auth = false
supports_websockets = false
```

PowerShell:

```powershell
$env:NEXUS_API_KEY = '<KEY_VUA_TAO>'
codex
# Đối với extension: đóng các cửa sổ VS Code, rồi mở từ terminal này:
code .
```

Codex-managed accounts được dùng cho inference thật. Chế độ mock chỉ dùng để
kiểm thử; không đại diện cho việc truy cập model thật. Các function/custom
tools của client được đăng ký thành dynamic tools trong App Server. Khi model
gọi công cụ, Gateway trả function_call/custom_tool_call cho client và dừng turn
backend; client thực thi tại máy của mình rồi gửi lịch sử cùng tool output
trong yêu cầu tiếp theo. Backend chạy thread ephemeral, read-only và tắt shell
của Gateway. Đây là cầu nối có giới hạn, không phải triển khai đầy đủ OpenAI API.

Hỗ trợ văn bản, tool functions/custom và namespaces; chưa hỗ trợ ảnh/âm thanh,
web search tích hợp, WebSocket, forced tool_choice hay `/responses/compact`.
Token usage không được suy đoán khi App Server không cung cấp. Codex thông
thường gửi toàn bộ lịch sử với `store=false`. `store=true` hỗ trợ
`previous_response_id` trong bộ nhớ tối đa 15 phút, theo từng key, tối đa 64
responses; lịch sử này mất khi API khởi động lại.

Kiểm thử tích hợp với database local và Codex CLI đã cài:

```powershell
$env:RUN_GATEWAY_DB_TESTS = 'true'
pnpm exec node --env-file=.env node_modules/vitest/vitest.mjs run
```

Các kiểm thử tạo rồi xóa người dùng/key riêng, dùng model runner kiểm thử và
không sử dụng tài khoản ChatGPT thật. Có kiểm tra Codex CLI nhận tool call,
thực thi lệnh in chuỗi trong thư mục tạm và gửi tool output về Gateway.

Tham khảo cấu hình Codex chính thức:
https://learn.chatgpt.com/docs/config-file/config-advanced

## 1. Health & Readiness
- `GET /health` — Liveness probe (`{ status: "ok", timestamp }`)
- `GET /ready` — Readiness probe checking PostgreSQL, Redis, Codex adapter mode, and circuit breaker state.

## 2. Application Authentication
- `GET /api/v1/auth/status` — Returns `{ initialized: boolean }`
- `POST /api/v1/auth/register-admin` — Initial Owner registration (only when `initialized === false`)
- `POST /api/v1/auth/login` — Authenticates user and sets `nexus_session` HttpOnly cookie
- `POST /api/v1/auth/logout` — Revokes active session and clears cookie
- `GET /api/v1/auth/me` — Returns current authenticated user
- `GET /api/v1/auth/sessions` — Lists active sessions for current user
- `DELETE /api/v1/auth/sessions/:id` — Revokes a specific session

## 3. Account Management (ChatGPT SIWC)
- `GET /api/v1/accounts` — List accounts (`?search=&status=`)
- `POST /api/v1/accounts/connect` — Initiate SIWC OAuth PKCE flow (or `dev_mock` in dev/test only)
- `GET /api/v1/accounts/oauth/callback` — OAuth 2.0 callback handler
- `GET /api/v1/accounts/:id` — Account detail, discovered models, usage snapshots, rate-limit events
- `PATCH /api/v1/accounts/:id` — Update label or disabled flag
- `DELETE /api/v1/accounts/:id` — Disconnect account & revoke stored OAuth connection
- `POST /api/v1/accounts/:id/test` — Test connection, sync models, and capture usage snapshot
- `POST /api/v1/accounts/:id/refresh` — Refresh account status

## 4. Models, Threads & Streaming Turns
- `GET /api/v1/models` — List discovered models (`?accountId=&includeHidden=`)
- `GET /api/v1/threads` — List Codex sessions
- `POST /api/v1/threads` — Create a new isolated Codex thread
- `GET /api/v1/threads/:id` — Get thread and turn history
- `POST /api/v1/threads/:id/turns` — Execute turn (`?stream=true` or `Accept: text/event-stream` for SSE)
- `POST /api/v1/turns/:id/cancel` — Interrupt an active streaming turn

## 5. Observability, Team & Settings
- `GET /api/v1/usage`, `GET /api/v1/requests`, `GET /api/v1/jobs`, `GET /api/v1/logs`
- `GET /api/v1/notifications`, `POST /api/v1/notifications/:id/read`
- `GET /api/v1/team`, `POST /api/v1/team/invitations`, `DELETE /api/v1/team/invitations/:id`, `PATCH /api/v1/team/members/:id/role`
- `GET /api/v1/settings`, `PATCH /api/v1/settings`

## 6. Structured Error Format
All errors return:
```json
{
  "code": "RATE_LIMITED",
  "message": "Provider rate limit reached for this ChatGPT account.",
  "requestId": "uuid",
  "retryable": true,
  "suggestedAction": "Wait until the provider rate-limit window resets."
}
```
