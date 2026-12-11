# Gateway provider và MCP quản lý

Gateway vẫn là model provider của Codex tại `/v1/responses`. MCP quản lý dùng
endpoint riêng `/mcp` và token riêng, không thay đổi cấu hình provider hiện tại.

Hybrid native provider và bộ công cụ `gateway_status`, `provider_list`,
`provider_health`, `provider_capabilities`, `account_list`, `account_status`,
`account_select`, `quota_status`, `session_status`, `compatibility_report`,
`diagnostics` được mô tả trong [kiến trúc Hybrid](../ARCHITECTURE.md).
MCP vẫn chỉ quản lý; native inference đi trực tiếp từ Gateway tới API upstream.

## Kết nối

1. Đăng nhập Gateway, mở **MCP Management** (`/mcp-management`).
2. Tạo token, chọn hạn dùng và các quyền cần thiết. Mặc định chỉ đọc.
3. Lưu token vào biến môi trường `NEXUS_MCP_TOKEN` trên máy dùng Codex.
4. Thêm vào cuối `~/.codex/config.toml`, giữ nguyên phần model provider:

```toml
[mcp_servers.nexus_management]
url = "https://your-domain/mcp"
bearer_token_env_var = "NEXUS_MCP_TOKEN"
tool_timeout_sec = 120
```

```powershell
$env:NEXUS_MCP_TOKEN = '<TOKEN_MCP>'
# Giữ biến NEXUS_API_KEY đang dùng cho model provider.
codex
```

VS Code cần khởi động từ môi trường đã đặt hai biến. Xem `/mcp` trong Codex để
kiểm tra kết nối. URL local là `http://localhost:4000/mcp`; API_URL trong `.env`
phải đúng tên miền/IP công khai khi host trên server. Dùng HTTPS qua Internet.

## Quyền và công cụ

- `read`: liệt kê tài khoản, trạng thái, quota, model và metadata API key.
- `accounts:write`: bắt đầu/hủy đăng nhập, đổi tên, bật/tắt, kiểm tra và ngắt kết
  nối các tài khoản thuộc chủ token.
- `keys:write`: tạo, đổi danh sách tài khoản/chế độ định tuyến và thu hồi key.

Token không được truy cập tài khoản/key của người khác, kể cả khi người dùng có
vai trò quản trị. Role, thời hạn và thu hồi được kiểm tra lại trên từng HTTP
request; hạ role xuống VIEWER loại bỏ các công cụ ghi. Model API key, cookie
phiên quản trị và token MCP không thay thế cho nhau.

Kết quả MCP không trả API key đầy đủ, access/refresh token, mã thiết bị hay URL
OAuth. Khi tạo key qua MCP, raw key được mã hóa AES-256-GCM trong một bản ghi
tạm có hạn 10 phút. MCP trả metadata và link vào console. Chủ key đăng nhập
console rồi bấm **Hiện key để lưu** để nhận đúng một lần. Token MCP không gọi
được endpoint nhận key. Các key tạo trực tiếp trên UI vẫn hiển thị một lần
như trước.

Thêm tài khoản qua MCP trả link vào Accounts; người dùng mở console để hoàn tất
device-code sign-in trên OpenAI. Luồng này dùng được khi Gateway ở server và
trình duyệt ở máy cá nhân. Tiến trình OAuth và credentials do Codex quản lý,
MCP chỉ trả tiến độ an toàn.

Server dùng SDK MCP chính thức, Streamable HTTP ở chế độ stateless JSON. Không
có session MCP dài hạn chứa quyền cũ; GET/SSE liên tục không được mở, không có
khả năng resume các tác vụ quản lý sau khi mất kết nối. Giới hạn body mặc định
của API, giới hạn phần tử tool input và rate limit HTTP vẫn áp dụng. Host và
Origin được kiểm tra theo API_URL, APP_URL, CORS_ORIGIN.

## Chọn tài khoản và failover

Key cũ giữ `routingMode=manual`. Tại API Keys hoặc qua MCP có thể đổi sang
`auto`. Header `X-Nexus-Account-Id` luôn cố định một tài khoản, kể cả khi key ở
chế độ auto.

Auto lọc tài khoản bị tắt, ngắt kết nối, cần đăng nhập lại, đang cooldown hoặc
hết quota đã được nhà cung cấp báo. Chọn theo số request đang chạy rồi lần
thành công gần nhất; tài khoản mặc định là ưu tiên khi các điều kiện bằng nhau.
Tối đa ba tài khoản được thử trong một request. Quota được đọc tối đa một lần
mỗi 60 giây trong luồng inference; người dùng có thể yêu cầu refresh riêng.
Không ước lượng phần trăm khi provider không cung cấp dữ liệu.

Failover chỉ xảy ra với lỗi server/kết nối tạm thời trước khi có text hoặc
reasoning summary trả về. Tài khoản lỗi được cooldown 30 giây. Khi upstream trả
429/quota, request đó dừng và cập nhật trạng thái tài khoản; không retry nó qua
danh tính khác. Các request mới chỉ chọn tài khoản còn đủ điều kiện. Quyền và
giới hạn sử dụng của từng tài khoản vẫn áp dụng độc lập.

Sau khi đã có nội dung streaming, lỗi được trả qua `response.failed`, giữ
nguyên phần đã nhận. Không nối output từ hai tài khoản vào cùng response.
`previous_response_id` luôn giữ tài khoản gốc. Opaque/encrypted reasoning cần
chỉ định tài khoản hoặc một previous_response_id đã lưu; không tự chuyển.
Với lịch sử đầy đủ dạng văn bản và tool outputs, client có thể tiếp tục request
mới qua tài khoản đủ điều kiện mà vẫn giữ nguyên lịch sử thấy được ở client.

## Reasoning và phạm vi tương thích

Gateway chuyển `reasoning.effort` và `reasoning.summary` sang App Server, trả
các reasoning summary events mà provider cho phép hiển thị. Không trả raw
internal reasoning hoặc tự tạo encrypted reasoning state.

Streaming, client function/custom tools và MCP tools cùng hoạt động với
provider HTTP hiện tại. App Server vẫn không phải proxy đầy đủ của Responses
API: ảnh, audio, built-in web search, WebSocket và `/responses/compact` chưa
được hỗ trợ. Không cam kết giữ đầy đủ mọi chức năng Codex hoặc di chuyển một
phiên có trạng thái opaque sang tài khoản khác. Những endpoint/tính năng chưa
được triển khai tiếp tục trả lỗi rõ ràng, không giả lập thành công.

## Kiểm thử và nâng cấp

Thay đổi được xây dựng trong bản staging, dùng PostgreSQL/Redis và credentials
test riêng. Có kiểm thử hồi quy các endpoint cũ, SDK MCP chính thức, phân quyền,
không lộ key, nhận secret một lần, quota, manual/auto routing, failover trước
output, dừng sau partial output/reasoning, và Codex CLI dùng provider cùng MCP.
Các model responses và lỗi upstream trong kiểm thử là mô phỏng; chúng không
chứng minh chất lượng/khả năng truy cập model thật hoặc mọi chính sách tổ chức.
Đăng nhập thực tế vẫn cần chủ tài khoản hoàn tất ở OpenAI.

Migration chỉ thêm cột/bảng, key hiện tại giữ nguyên secret và manual routing.
Không thay file `.env`, auth.json hoặc cấu hình Codex cá nhân khi nâng cấp. Sao
lưu code và database trước khi cập nhật, tránh restart khi có turn đang chạy.

Nguồn chính thức:

- https://learn.chatgpt.com/docs/extend/mcp
- https://learn.chatgpt.com/docs/app-server
- https://ts.sdk.modelcontextprotocol.io/server

