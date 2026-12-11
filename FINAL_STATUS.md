# Final status

Ngày hoàn tất: 2026-12-11, Asia/Bangkok.

### Follow-up: codex-api client configuration

Đã sửa profile riêng `C:/Users/Admin/.codex-api/config.toml`: env_key hiện là
NEXUS_API_KEY, không chứa key thật. Key hợp lệ được đặt trong biến môi trường
User và hàm codex-api nạp biến này khi cần, rồi khôi phục environment của shell
sau khi kết thúc. File thực tế trước đó còn thiếu tiền tố nexus- trong key.
Config và PowerShell profile cũ được sao lưu trong thư mục backup-nexus bên
trong .codex-api; không thay profile .codex mặc định.

Kiểm thử client thật còn phát hiện Gateway bridge nhầm developer additional_tools
với text message. Đã map declaration sang dynamic client tools, giữ declaration
trong stored history để continuation hoạt động và tôn trọng tool_choice=none.
Native Responses passthrough tiếp tục giữ nguyên input. Không tắt sandbox hoặc
approval policy để sửa lỗi này.

94/94 regression tests đạt (13 files); API build đạt. Chính lệnh codex-api,
profile thật và model đang chọn gpt-5.6-luna đã hoàn tất turn, trả chính xác
NEXUS_CLIENT_OK qua Gateway. Source/database backup cho đợt sửa bridge:
`backups/pre-codex-api-2026-12-11T08-42-02-224Z/`.

**Đã triển khai Hybrid Gateway vào bản local tại E:/API_OPENAI.** Phát triển và
regression chạy trong staging độc lập trước khi cập nhật. Không thay .env, auth
homes, key hiện hữu hoặc cấu hình Codex cá nhân. Ba migration native bổ sung đã
áp dụng thành công; giữ nguyên hai tài khoản ChatGPT đã kết nối.

### Cập nhật danh sách model 6.2

Gateway trước đó trỏ tới Codex 0.165.0: model/list của cả hai tài khoản không
trả gpt-6.2-astra/sol. Với bản chính thức 0.166.0, cả hai tài khoản trả đủ hai
model mới. Repository pin bản 0.166.0; CODEX_BIN_PATH=bundled dùng bản này riêng
cho Gateway, không sửa Codex cài toàn máy. Đường dẫn binary tự cấu hình cũ vẫn
được hỗ trợ. Biến CODEX_BIN_PATH là thay đổi .env duy nhất của đợt sửa model này.

Đã kiểm thử hồi quy lại: 90/90 tests, 13 files, build thành công, audit production
0 vulnerabilities. Hai phép gọi thật gpt-6.2-sol và gpt-6.2-astra đều trả
NEXUS_62_OK qua streaming, mỗi model 6 deltas. Đây là bằng chứng text inference
qua App Server, không xác minh toàn bộ native API/multimodal capabilities.
Cache model đã được đồng bộ cho cả hai tài khoản: mỗi tài khoản có 8 model hiển
thị, gồm đủ gpt-6.2-astra và gpt-6.2-sol. Gateway đã khởi động lại và /ready tốt.
Backup đợt sửa model: `backups/pre-models-62-2026-12-11T08-21-39-463Z/`;
bao gồm database, source cũ, .env trước thay đổi và kết quả kiểm thử mới.

## Sử dụng

- Console: http://localhost:3000
- Native API provider: http://localhost:3000/providers
- Gateway model key và Base URL: http://localhost:3000/api-keys
- MCP management token/config: http://localhost:3000/mcp-management
- Inference Base URL: http://localhost:4000/v1
- MCP endpoint: http://localhost:4000/mcp

Native provider cần credential API chính thức do người dùng cung cấp. Tại thời
điểm kiểm tra chưa có native provider trong database local; các account ChatGPT
vẫn dùng App Server. Không dùng token ChatGPT để giả lập quyền API.

## Đã kiểm chứng

| Kiểm tra | Kết quả |
|---|---|
| Regression độc lập | 88/88 tests, 12 files |
| Native suite | 21 cases + 2 reset-window unit tests |
| Build staging và local | PASS |
| Production dependency audit | 0 vulnerabilities được báo cáo |
| Nginx config syntax | PASS; warning http2 cũ đã ghi trong TEST_RESULTS |
| Public browser chunks | API URL đúng, selected private env values không xuất hiện |
| Local /ready | PASS: PostgreSQL/Redis up, app-server mode, circuit closed |
| Local new console routes | HTTP smoke PASS; chưa kiểm tra trực quan UI |
| API/MCP auth guards | Unauthenticated requests nhận 401 |
| Existing real-account inference sau nâng cấp | PASS: NEXUS_SMOKE_OK, 6 streaming deltas |
| Backup custom dump index | pg_restore --list PASS |

Native fixtures kiểm tra exact JSON/SSE/frame preservation, hình ảnh/file/tool
payload, citations, opaque reasoning/compaction, session affinity, cancellation,
network break, scopes và quota errors. Session cũ giữ tài khoản gốc dù đổi default
sang account hoặc adapter khác, miễn grant còn hợp lệ.

Codex CLI 0.165.0 được chạy trực tiếp tới controlled upstream và qua Gateway.
Text workflow PASS. Command-tool execution bị Codex policy chặn ở cả hai đường;
structured tool error và continuation được giữ nguyên. Tính năng thực thi shell
trong phép so sánh này là **PARTIAL**, không bỏ sandbox/approval policy để ép PASS.

## Còn giới hạn

Native live provider/model features vẫn **NOT_VERIFIED**: chưa có API credential
để kiểm chứng ảnh thật, web search thật, native reasoning/compact/resume và WS trên
upstream thật. Audio/Realtime/Live, Files upload và native OAuth renewal chưa
triển khai. Không cam kết full parity mọi chức năng Codex hoặc di chuyển opaque
state giữa tài khoản/provider. Không có native identity retry khi gặp 429.

## Backup và bằng chứng

Backup trước native upgrade:
`backups/pre-native-2026-12-11T07-02-04-140Z/`.

Thư mục chứa database.dump, source của các file cũ, promotion manifest và
`verification/` với JSON test report, logs build/test/audit, CLI policy result,
post-deployment smoke và real-account smoke result. Hệ thống được restart khi
không có turn/job đang hoạt động; bản local hiện chạy bằng pnpm dev như trước.

## Tài liệu

- [Architecture và phân tích bridge/upstream](ARCHITECTURE.md)
- [Native compatibility matrix](NATIVE_COMPATIBILITY_MATRIX.md)
- [Protocol coverage](PROTOCOL_COVERAGE.md)
- [Security review](SECURITY_REVIEW.md)
- [Test results](TEST_RESULTS.md)
- [Migration và rollback](MIGRATION_GUIDE.md)
- [Known limitations](KNOWN_LIMITATIONS.md)
