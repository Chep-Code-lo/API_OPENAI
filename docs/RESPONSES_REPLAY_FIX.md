# Responses replay: nguyên nhân và bản sửa (2026-12-11)

## Bằng chứng và lifecycle

- VPS hiện không đăng ký Native Provider (`providers: []`). Các request bị lỗi đi qua **ChatGPT App Server Bridge**, không phải Native Responses Proxy.
- Request `49371e87-2cab-473c-ad5d-25fd58105148` trả 400 với lỗi Rustponses cannot replay; request `5588cf84-0f97-4a76-ac0b-696c3c9cd592` trả 400 với lỗi **Encrypted content item_id did not match the target item id**. Log không chứa prompt, token hoặc ciphertext.
- CLI → `/v1/responses` → xác thực Gateway key/grants → thử Native Provider → Bridge khi tài khoản không có Native Provider → affinity → `InferenceRouter` → account-scoped App Server transport → `thread/start` ephemeral → `thread/inject_items` → `turn/start` → upstream → RPC notifications → `normalizeCodexError` → JSON/SSE cho CLI.
- Chuỗi lỗi đến từ upstream qua App Server. Repository không chứa implementation Rustponses/Python Responses nên chưa thể định vị hàm bên trong dịch vụ upstream hoặc khẳng định mọi lỗi replay có cùng nguyên nhân.

## Nguyên nhân cụ thể được sửa

Bridge đã gắn ciphertext reasoning vào ID `rs_*` tự sinh, rồi xóa ID khi inject lại lịch sử. Ciphertext có thể xác thực cả upstream item ID; thay ID làm cặp ID/ciphertext không còn hợp lệ. Bản sửa giữ nguyên ID từ summary event/raw upstream item và giữ ID khi inject opaque reasoning. Message `phase` và metadata trong lịch sử cũng không còn bị bỏ khi dựng lại message; tool `call_id` và kết quả đã thực thi được giữ nguyên.

Giữ cùng tài khoản là cần thiết nhưng chưa đủ: Bridge tạo thread mới ở mỗi request, không phải continuation trực tiếp của upstream response chain. Bridge còn đổi function/custom tools thành dynamic-tool aliases và kết thúc tại tool boundary. Nó không thể đại diện lossless cho mọi hosted tool, encrypted tool/message hoặc compaction state.

`previous_response_id` của Bridge tham chiếu lịch sử Gateway trong RAM, theo đúng API key/tài khoản, tối đa 64 entry và 15 phút; không phải upstream response ID. Restart/expiry không thể khôi phục chain này từ ID. Native `previous_response_id` được chuyển nguyên trạng, có affinity trong DB; DB chỉ giữ binding, không giữ response payload. Không có việc thay tài khoản/provider để vượt lỗi hoặc quota.

## Phục hồi Native có giới hạn

Biến mới, mặc định tắt:

```dotenv
NATIVE_REPLAY_RECOVERY_ORIGINS=
```

Chỉ điền origin đã xác minh hỗ trợ replay bằng full input. Biến này không tạo Native Provider, không bật phục hồi cho Bridge và không đổi endpoint/authentication upstream.

Khi được bật, chỉ `POST /v1/responses` nhận **HTTP 400 JSON với đúng lỗi persisted Rustponses replay**, trước mọi downstream output, mới được xem xét retry **một lần**:

1. Phải có chain hoàn chỉnh đã giữ từ response `completed`, cùng key, account, provider/URL/credential revision.
2. Model, instructions, tools và các option chưa biết phải giữ nguyên; chỉ input, previous ID, stream/store được khác. Không chuyển identity hoặc model family.
3. Nối toàn bộ retained input + output trước đó + input mới; chỉ bỏ `previous_response_id` để tạo chain mới. Giữ IDs, ciphertext, phase, metadata và tool outputs; không chạy tool trong Gateway.
4. Không tự retry hosted tools, compaction, item references, conversation IDs, background, auto-truncation, context management, thiếu reasoning ciphertext hoặc thiếu chứng cứ usage/state đầy đủ. Không retry network errors, generic 400, partial output hoặc SSE error sau HTTP 200.
5. Retry dùng nguyên provider/auth/session headers, timeout/cancellation và user slot ban đầu. Lỗi lần hai kết thúc ngay; không có vòng lặp hoặc fallback identity. Header `X-Nexus-Replay-Recovery: full-retained-input` chỉ báo attempt đã diễn ra, không khẳng định upstream hoàn thành.

Retention chỉ nằm trong RAM: 15 phút (dọn mỗi 30 giây), tối đa 64 entry, 2 MiB/entry, 8 MiB tổng; không lưu `store=false`, không ghi payload ra DB/log. Quá hạn, quá kích thước, eviction hoặc restart → từ chối phục hồi tự động. Không tự fetch/expand server conversation hoặc compaction.

Bridge vốn đã gửi full client history vào thread mới, vì vậy không retry y hệt khi bị replay rejection. Summary thiếu ID/ciphertext, conversation IDs, compaction và opaque tool/message state được từ chối rõ ràng thay vì bị âm thầm bỏ. Output opaque không thể dịch lossless cũng trả lỗi. Lỗi replay/verification là 400 không retryable, không làm account khỏe bị cooldown. Request logs ghi account đã chọn cả khi Bridge thất bại và lưu lỗi SSE để truy vết.

## Kiểm chứng và giới hạn

Các file thay đổi: `apps/api/src/services/responses-bridge.ts` (ID/ciphertext, metadata, opaque output); `apps/api/src/routes/compatible.ts` (reasoning ID, kiểm tra checkpoint, account/error tracing); `apps/api/src/services/native/responses-proxy.ts` và `retained-responses.ts` (retention/recovery); `packages/codex-adapter/src/error-normalizer.ts` và `packages/shared/src/errors.ts` (phân loại lỗi/hướng dẫn); `packages/config/src/index.ts` và `.env.example` (opt-in). Tài liệu nằm ở file này.

- `pnpm --filter @nexus/api... build`: PASS.
- Smoke bằng upstream/transport giả lập: ID/ciphertext giữ nguyên qua inject/output; retained input và unknown fields còn nguyên; sai key/account scope/model/prefix, compaction, hosted tools và incomplete baseline không được phục hồi; JSON 400 → full-input retry cùng auth → SSE; lần từ chối thứ hai dừng sau một retry: PASS.
- Không mở rộng test suite/benchmark, không gửi thêm inference thật hoặc dùng reset credits. Smoke không xác nhận mọi backend xử lý reasoning/compaction thành công.
- Checkpoint cũ chứa ID sai/mất ciphertext không thể sửa bằng cách đoán ID, giải mã blob hoặc chỉ gửi lại tin nhắn cuối. Dùng upstream service/account gốc còn giữ phiên hoặc khôi phục complete client checkpoint, rồi tạo chain mới. Không thực thi lại tool đã chạy chỉ để dựng lịch sử.
- Recovery SSE/WebSocket và persisted hosted-tool/compaction replay vẫn **NOT_VERIFIED/không tự retry**. Native passthrough vẫn bảo toàn dữ liệu và event; Bridge chưa đạt native compatibility cho các trạng thái đó.
- Không thay sandbox/approval, OAuth, Cloudflare, database schema, volume, Prisma runtime helper hoặc quota policy. Bản sửa hiện ở repository; chưa redeploy VPS.

## Tham chiếu

- [OpenAI conversation state](https://developers.openai.com/api/docs/guides/conversation-state): replay toàn bộ output, giữ reasoning/assistant phase và prefix.
- [OpenAI reasoning](https://developers.openai.com/api/docs/guides/reasoning): encrypted reasoning và giới hạn tái sử dụng theo model family.
- [Codex client](https://github.com/openai/codex/blob/0a6b8355dbfc9a9b2de6e5754051211cd02b64ec/codex-rs/core/src/client.rs): `get_incremental_items`, `prepare_websocket_request`, `try_switch_fallback_transport` giữ full request, chỉ dùng delta khi prefix/options khớp và reset transport state khi fallback. Đây không phải bằng chứng Codex tự phục hồi mọi lỗi Rustponses; checkout tham khảo khác binary Gateway đang pin 0.166.0. Không tìm thấy workaround chính thức riêng cho đúng thông báo lỗi trong checkout này; không dựa vào workaround bỏ reasoning của bên thứ ba.

## Redeploy và rollback không xóa dữ liệu

Patch triển khai được xuất riêng kèm script trong `backups/responses-replay-release-*`. Upload hai file `.patch` và `.sh` lên `/tmp/` VPS, rồi chạy `bash /tmp/redeploy-responses-replay.sh`. Script dùng `git apply --check` để dừng nếu source VPS đã sửa không tương thích; không ghi đè ép các chỉnh sửa đó.

Script backup source và PostgreSQL dump, lưu image cũ, build bằng `docker build --network host`, chỉ recreate API rồi reload nginx. Không migrate DB, không đụng `.env` thật, volume, worker/web, Tunnel hoặc dịch vụ khác. Chờ các request/SSE đang chạy kết thúc trước khi recreate; lịch sử RAM không sống qua restart.

Nếu health check thất bại, script tự đưa image API cũ lên lại. Backup source và image ID nằm trong thư mục backup được in ra; source vẫn ở bản đã patch để kiểm tra. Muốn build lại bản cũ sau rollback thì khôi phục source từ backup trước. Không dùng `docker compose down -v`, `volume rm` hoặc xóa workspace.
