# Native compatibility matrix

`PASS`: tiêu chí nội dung/giao thức đã được assertion kiểm chứng trong môi trường
ghi rõ. `PARTIAL`: chỉ kiểm chứng một phần. `FAIL`: kiểm thử tiêu chí đó thất bại.
`UNSUPPORTED`: Gateway chưa triển khai. `NOT_VERIFIED`: thiếu bằng chứng thực tế.
Không dùng HTTP 200 để suy ra feature PASS.

Native test upstream là server điều khiển trong test suite, không phải OpenAI
thật. Cột live áp dụng độc lập cho từng provider, model và `official_api_key`.

| Feature | Native transport fixture | OpenAI API/model thật | ChatGPT App Server bridge |
|---|---|---|---|
| Text / unknown JSON / numeric precision | PASS: raw body và response so với direct | NOT_VERIFIED | PARTIAL: existing bridge tests + live smoke |
| Image attachment | PASS: structured input giữ nguyên | NOT_VERIFIED: chưa kiểm tra hiểu ảnh | UNSUPPORTED ở bridge |
| Image tool output | PASS: image result không đổi sang text | NOT_VERIFIED | UNSUPPORTED ở bridge |
| File input | PASS: structured file reference giữ nguyên | NOT_VERIFIED | UNSUPPORTED |
| Function / parallel / multi-turn history | PASS transport; PARTIAL CLI shell execution bị policy chặn, structured error round trip giữ nguyên | NOT_VERIFIED: chưa chạy model thật gọi tool nhiều lượt | PARTIAL: client-tool round trip đã có |
| Web search / citations | PASS: request và citation fixture giữ nguyên | NOT_VERIFIED: chưa thực hiện search thật | UNSUPPORTED ở bridge |
| Reasoning + encrypted content | PASS: settings/items giữ nguyên | NOT_VERIFIED | PARTIAL: public summaries |
| Manual compaction | PASS: encrypted compact output giữ nguyên | NOT_VERIFIED: chưa xác minh chất lượng context | UNSUPPORTED ở bridge |
| Auto-compaction | PARTIAL: context_management và opaque window đi nguyên | NOT_VERIFIED: chưa ép model chạm threshold | UNSUPPORTED |
| Long conversation | PARTIAL: long input forwarded | NOT_VERIFIED: chưa soak-test / context exhaustion | PARTIAL: replay history |
| HTTP SSE streaming | PASS: exact bytes, order, future events | NOT_VERIFIED native; live bridge stream đã chạy | PARTIAL: reconstructed events |
| WebSocket | PASS: direct/proxy frame comparison | NOT_VERIFIED | UNSUPPORTED |
| Resume / previous_response_id | PASS: persistent affinity, key/account isolation | NOT_VERIFIED: upstream state lifetime | PARTIAL: in-memory 15 phút |
| Cancellation | PASS: downstream abort đóng upstream socket | NOT_VERIFIED: provider billing/background cancellation | PARTIAL: turn interruption |
| Auth renewal | PARTIAL: API-key rotation test; OAuth cũ giữ nguyên | NOT_VERIFIED: native OAuth renewal chưa triển khai | Codex quản lý refresh; không thay đổi |
| Rate limits | PASS: 429/Retry-After/body preserved, không identity retry | NOT_VERIFIED: quota thật | Existing quota/routing tests |
| Network interruption | PASS: partial bytes + broken stream; không synthetic success | NOT_VERIFIED: production network | Existing failover/partial-output tests |
| GET /models | PASS: body/query/ETag preserved | NOT_VERIFIED | Existing discovery |
| Codex-native catalog | PARTIAL: explicit catalog path forwarded; thiếu path trả 501 | NOT_VERIFIED: không fabricate metadata | Không tạo catalog giả |
| MCP integration | PASS: official SDK + installed CLI regression | NOT_VERIFIED với native live inference đồng thời | PASS trong controlled suite |
| Audio / Realtime / Live | UNSUPPORTED | NOT_VERIFIED | Không thêm media mapping |

Runtime registry không quảng cáo các feature của provider/model là supported
khi mới có fixture evidence; trả `NOT_VERIFIED`. Native mode ưu tiên passthrough,
upstream chịu trách nhiệm xác nhận model entitlement và feature validity. Không
có silent fallback sang bridge, provider khác hay tài khoản khác cho state cũ.
