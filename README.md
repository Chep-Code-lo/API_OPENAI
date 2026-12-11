# Nexus Codex Gateway

**Nexus Codex Gateway** là hệ thống web self-hosted dùng để quản lý các tài khoản **ChatGPT Subscription** được ủy quyền hợp lệ (qua **Sign in with ChatGPT — OAuth 2.0 + PKCE**) và tích hợp **OpenAI Codex App Server** (`@openai/codex`) vào môi trường phát triển tập trung, không cần OpenAI API Key hay mua thêm API credits.

---

## Tính năng chính

- **Xác thực 2 lớp độc lập**:
  - **Application Auth**: Đăng ký Admin khởi tạo, đăng nhập phiên HttpOnly cookie, RBAC (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`), lời mời nhóm và thu hồi phiên.
  - **Sign in with ChatGPT (SIWC)**: Luồng OAuth 2.0 Authorization Code + PKCE (`S256`), xác thực OIDC `id_token` qua JWKS, gia hạn token tự động và mã hóa AES-256-GCM khi lưu trữ.
- **Tích hợp chính thức Codex App Server**: Giao tiếp JSON-RPC 2.0 qua `stdio` (`codex app-server --listen stdio://`), hỗ trợ liệt kê model động (`model/list`), quản lý thread (`thread/start`, `thread/resume`), thực thi turn (`turn/start`), hủy turn (`turn/interrupt`) và streaming SSE thời gian thực.
- **Cô lập tài khoản & Tôn trọng giới hạn gói cước**: Mỗi người dùng chỉ sử dụng tài khoản ChatGPT do chính mình ủy quyền; hệ thống không gộp credential cá nhân hoặc xoay vòng danh tính để né rate limit.
- **Hàng đợi & Phục hồi**: BullMQ + Redis, giới hạn đồng thời theo người dùng, circuit breaker, tự động tạm dừng job khi gặp `RATE_LIMITED` và thông báo chủ tài khoản.
- **Dashboard & Playground hiện đại**: Next.js App Router, Tailwind CSS, TanStack Query, Recharts, hỗ trợ Dark/Light theme, SSE streaming và copy mã nguồn.

---

## Yêu cầu hệ thống

- **Node.js**: >= 22 LTS
- **pnpm**: >= 9 (khuyến nghị pnpm 10/12)
- **PostgreSQL**: >= 16
- **Redis**: >= 7
- **VPS Production**: Ubuntu 22.04 LTS (x86_64), Docker Engine, Docker Compose plugin, tên miền trỏ về VPS.

---

## Hướng dẫn cài đặt nhanh (Local Development)

1. **Sao chép cấu hình môi trường:**
   ```bash
   cp .env.example .env
   ```
   Cập nhật `ENCRYPTION_MASTER_KEY` (64 ký tự hex) và `SESSION_SECRET` (tối thiểu 32 ký tự).

2. **Khởi động PostgreSQL & Redis bằng Docker:**
   ```bash
   docker compose up -d
   ```

3. **Cài đặt dependencies, sinh Prisma Client và chạy migration:**
   ```bash
   pnpm install
   pnpm db:generate
   pnpm db:migrate:deploy
   ```

4. **Chạy hệ thống ở chế độ phát triển:**
   ```bash
   pnpm dev
   ```
   - Dashboard Web: `http://localhost:3000`
   - API Server: `http://localhost:4000`
   - OpenAPI Docs: `http://localhost:4000/docs`

5. **Khởi tạo tài khoản Owner đầu tiên:**
   Truy cập `http://localhost:3000/setup` để tạo tài khoản quản trị viên đầu tiên.

---

## Tài liệu chi tiết

**Hybrid Native Responses:** mở `/providers` để thêm API provider chính thức.
Account ChatGPT cũ vẫn dùng App Server. Xem [kiến trúc Hybrid](ARCHITECTURE.md),
[bảng tương thích có bằng chứng](NATIVE_COMPATIBILITY_MATRIX.md) và
[migration/rollback](MIGRATION_GUIDE.md). Native transport không đồng nghĩa mọi
model thật đã được xác minh; các giới hạn còn lại nằm trong [báo cáo cuối](FINAL_STATUS.md).

Để kết nối **Codex CLI / VS Code** qua API Key và Base URL, mở trang
`http://localhost:3000/api-keys` sau khi đăng nhập. Chọn tài khoản ChatGPT,
tạo key, tải danh sách model và sao chép cấu hình `config.toml` trên trang.
Gateway có `/v1/models`, `/v1/responses` và `/v1/chat/completions`; xem
[API reference](docs/API.md) để biết phạm vi hỗ trợ và cách kiểm thử.

Mở **MCP Management** (`/mcp-management`) để cấu hình Codex quản lý tài khoản/key qua MCP
trong khi vẫn dùng Gateway làm model provider. API Keys hỗ trợ manual/auto
routing và failover có giới hạn an toàn. Xem [MCP, routing và giới hạn tương thích](docs/MCP.md).

- [Nghiên cứu tài liệu chính thức OpenAI](docs/RESEARCH.md)
- [Kiến trúc hệ thống](docs/ARCHITECTURE.md)
- [Hướng dẫn cài đặt chi tiết (Tiếng Việt)](docs/INSTALLATION.md)
- [Hướng dẫn cấu hình Sign in with ChatGPT OAuth](docs/OAUTH_SETUP.md)
- [Tài liệu REST API](docs/API.md)
- [Bảo mật & Checklist](docs/SECURITY.md)
- [Triển khai Production trên Ubuntu 22.04 VPS](docs/DEPLOYMENT.md)
- [Xử lý sự cố thường gặp](docs/TROUBLESHOOTING.md)
- [Báo cáo kiểm thử thực tế](docs/TEST_REPORT.md)
- [Nhật ký thay đổi](docs/CHANGELOG.md)

