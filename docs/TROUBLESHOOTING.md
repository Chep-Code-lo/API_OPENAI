# Xử lý Sự cố Thường gặp (Troubleshooting)

## 1. Lỗi `SIWC_NOT_CONFIGURED` khi kết nối tài khoản ChatGPT
- **Nguyên nhân**: `ENABLE_LIVE_SIWC=false` hoặc chưa điền `SIWC_CLIENT_ID` hợp lệ trong `.env`.
- **Cách xử lý**: Đăng ký ứng dụng OAuth với OpenAI, cập nhật `SIWC_CLIENT_ID` và đặt `ENABLE_LIVE_SIWC=true`. Nếu đang phát triển cục bộ (`CODEX_MODE=mock`), chọn **Connect Dev Mock Account**.

## 2. Lỗi `CODEX_UNAVAILABLE` trong Production
- **Nguyên nhân**: Binary `codex` (`@openai/codex`) không tồn tại hoặc gặp lỗi khởi tạo.
- **Cách xử lý**: Kiểm tra `CODEX_BIN_PATH` và xác nhận `codex --version` chạy được trong container `api`.

## 3. Tài khoản chuyển sang trạng thái `RATE_LIMITED`
- **Nguyên nhân**: Tài khoản ChatGPT đã chạm ngưỡng giới hạn sử dụng từ OpenAI.
- **Cách xử lý**: Hệ thống tự động tạm dừng các job đang chờ (`PAUSED_RATE_LIMIT`) và thông báo cho chủ tài khoản. Worker sẽ tự khôi phục khi qua thời điểm `rateLimitResetAt`.

## 4. Lỗi `SECURITY VIOLATION: CODEX_MODE=mock is forbidden in production`
- **Nguyên nhân**: Bạn đang chạy với `NODE_ENV=production` nhưng vẫn để `CODEX_MODE=mock`.
- **Cách xử lý**: Đặt `CODEX_MODE=app-server` trong `.env`.
