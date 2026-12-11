# Hướng dẫn Cấu hình Sign in with ChatGPT (OAuth 2.0 + PKCE)

## Đăng nhập trực tiếp bằng Codex (khuyến nghị)

Trang **Accounts** hỗ trợ luồng ChatGPT do Codex App Server quản lý, không cần
đăng ký `SIWC_CLIENT_ID` riêng. Cài Codex CLI và cấu hình:

```env
CODEX_MODE=app-server
CODEX_BIN_PATH=codex
```

Trên Windows, đặt `CODEX_BIN_PATH` thành đường dẫn đầy đủ tới `codex.exe`
(bản native), vì tiến trình Node không chạy trực tiếp shim `codex.cmd`.
Chạy lại `pnpm dev` sau khi thay đổi `.env`.

1. Đăng nhập trang quản trị, vào **Accounts → Add Account** và nhập nhãn.
2. Chọn **Lấy link + mã đăng nhập**, sau đó sao chép link hoặc chọn **Mở trang đăng nhập OpenAI**.
3. Mở link trên máy cá nhân, đăng nhập tài khoản muốn thêm, nhập mã hiển thị trên Gateway, xác nhận trên OpenAI và quay lại Accounts.
   Trang tự theo dõi và lưu tài khoản khi OpenAI báo đăng nhập thành công.
4. Bấm **Test** để đồng bộ model và kiểm tra phiên.
5. Lặp lại để thêm tài khoản tiếp theo. Mỗi tài khoản có thư mục xác thực riêng.

Luồng **Đăng nhập trình duyệt trên máy chạy dự án** dùng callback local của
Codex, nên trình duyệt cần nằm trên máy chạy backend. Luồng **Lấy link + mã đăng
nhập** dùng được khi host Gateway trên server: bạn mở trang quản trị trên máy
cá nhân, lấy link và mã, rồi hoàn tất trên trang OpenAI. Server theo dõi kết
quả và lưu phiên đăng nhập. Tài khoản cần cho phép device code
authorization nếu OpenAI yêu cầu. Đăng nhập chưa hoàn tất hết hạn sau 15 phút;
nút Hủy đóng tiến trình và xóa dữ liệu xác thực tạm.

Codex tự lưu và gia hạn thông tin xác thực tại
`CODEX_WORKSPACE_ROOT/.codex-accounts/<connection-id>`. Đây là dữ liệu nhạy cảm
trên đĩa do Codex quản lý, không phải token đã mã hóa trong PostgreSQL.
Không đưa thư mục này lên Git hoặc public hosting; sao lưu với quyền truy cập
phù hợp nếu cần giữ các phiên đăng nhập. Disconnect thu hồi liên kết trong
Gateway, dừng phiên đang chạy và xóa thư mục xác thực cục bộ.

Tài liệu: https://learn.chatgpt.com/docs/app-server

Các phần dưới dành cho tích hợp SIWC riêng khi bạn đã có ứng dụng OAuth hợp lệ.

## 1. Điều kiện tiên quyết

Để sử dụng tính năng **Sign in with ChatGPT (SIWC)** trên môi trường thật:
1. Bạn cần đăng ký ứng dụng OAuth với OpenAI để nhận `SIWC_CLIENT_ID` (dạng `oaiapp_...`) và cấu hình `Redirect URI` hợp lệ.
2. Người dùng kết nối cần có gói **ChatGPT Plus** hoặc **ChatGPT Pro** đang hoạt động (đối với quyền sử dụng hạn mức gói cước).
3. Nếu ứng dụng chưa được cấp `SIWC_CLIENT_ID` hoặc quyền preview cho web redirect, hãy giữ `ENABLE_LIVE_SIWC=false`. Hệ thống sẽ thông báo rõ trạng thái cấu hình trên giao diện mà không tự ý giả lập dữ liệu sai lệch.

## 2. Cấu hình biến môi trường

Trong file `.env`:
```env
ENABLE_LIVE_SIWC=true
SIWC_ISSUER=https://auth.openai.com
SIWC_AUTHORIZE_URL=https://auth.openai.com/api/accounts/authorize
SIWC_TOKEN_URL=https://auth.openai.com/api/accounts/oauth/token
SIWC_JWKS_URL=https://auth.openai.com/.well-known/jwks.json
SIWC_CLIENT_ID=oaiapp_your_registered_client_id
SIWC_REDIRECT_URI=https://codex.example.com/api/v1/accounts/oauth/callback
SIWC_SCOPES="openid profile email offline_access resource.invoke chatgpt.tokens.use.direct"
SIWC_RESOURCE=https://api.openai.com/v1
EXT_AGENT_HOST_ID=nexus-codex-gateway-host-001
```

## 3. Quy trình kết nối tài khoản trên Dashboard

1. Đăng nhập vào Nexus Codex Gateway.
2. Vào mục **Accounts** -> nhấn **Add Account**.
3. Nhập nhãn gợi nhớ (ví dụ: `Personal ChatGPT Pro`).
4. Nhấn **Sign in with ChatGPT (Official OAuth)**.
5. Trình duyệt chuyển hướng đến `auth.openai.com` với PKCE (`S256`) và `state`.
6. Sau khi xác nhận ủy quyền, OpenAI chuyển hướng về `/api/v1/accounts/oauth/callback`. Gateway xác thực `state`, đổi `code` lấy token, kiểm tra `id_token` qua JWKS, mã hóa token bằng AES-256-GCM và lưu vào PostgreSQL.

## 4. Giới hạn và Lưu ý

- **Không gộp tài khoản**: Mỗi tài khoản ChatGPT chỉ thuộc về người dùng đã ủy quyền nó.
- **Thông tin hạn mức**: Trong giai đoạn preview của OpenAI, một số endpoint không trả về chính xác phần trăm quota còn lại hoặc thời gian reset. Khi đó hệ thống hiển thị `UNKNOWN` hoặc `UNAVAILABLE`.
