# Hướng dẫn Cài đặt Chi tiết (Installation Guide)

## 1. Yêu cầu môi trường

- **Hệ điều hành**: Ubuntu 22.04 LTS (VPS) hoặc Windows/macOS/Linux (Local Dev).
- **Node.js**: `>= 22.0.0`
- **pnpm**: `>= 9.0.0`
- **PostgreSQL**: `16.x`
- **Redis**: `7.x`
- **OpenAI Codex CLI** (cho chế độ `app-server` thật): `npm install -g @openai/codex`

## 2. Cài đặt Local Development

1. **Clone mã nguồn & cài đặt dependencies:**
   ```bash
   pnpm install
   ```

2. **Tạo file `.env` từ mẫu:**
   ```bash
   cp .env.example .env
   ```
   Tạo khóa mã hóa mạnh (trên Linux/macOS hoặc Git Bash):
   ```bash
   openssl rand -hex 32
   ```
   Điền vào `ENCRYPTION_MASTER_KEY` (đúng 64 ký tự hex) và `SESSION_SECRET`.

3. **Khởi động PostgreSQL & Redis:**
   ```bash
   docker compose up -d
   ```

4. **Khởi tạo cơ sở dữ liệu:**
   ```bash
   pnpm db:generate
   pnpm db:migrate:deploy
   ```

5. **Chạy toàn bộ hệ thống:**
   ```bash
   pnpm dev
   ```
   - Mở trình duyệt tới `http://localhost:3000/setup` để đăng ký tài khoản Owner đầu tiên.
   - Sau khi đăng nhập, bạn có thể vào mục **Accounts** để kết nối tài khoản ChatGPT (hoặc dùng `Connect Dev Mock Account` khi `CODEX_MODE=mock` trong môi trường dev).
