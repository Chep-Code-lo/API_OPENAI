# Nexus Codex Gateway

**Nexus Codex Gateway** là hệ thống web self-hosted dùng để quản lý các tài khoản **ChatGPT Subscription** được ủy quyền hợp lệ (qua **Sign in with ChatGPT — OAuth 2.0 + PKCE**) và tích hợp **OpenAI Codex App Server** (`@openai/codex`) vào môi trường phát triển tập trung, không cần OpenAI API Key hay mua thêm API credits.

---

## Tính năng chính

- **Xác thực 2 lớp độc lập**:
  - **Dashboard / Management**: Cloudflare Access xác minh JWT và ánh xạ vào Owner hiện có; local development chỉ qua localhost. Không còn đăng nhập/đăng ký bằng mật khẩu Gateway. RBAC và dữ liệu sở hữu được giữ nguyên.
  - **Sign in with ChatGPT (SIWC)**: Luồng OAuth 2.0 Authorization Code + PKCE (`S256`), xác thực OIDC `id_token` qua JWKS, gia hạn token tự động và mã hóa AES-256-GCM khi lưu trữ.
- **Tích hợp chính thức Codex App Server**: Giao tiếp JSON-RPC 2.0 qua `stdio` (`codex app-server --listen stdio://`), hỗ trợ liệt kê model động (`model/list`), quản lý thread (`thread/start`, `thread/resume`), thực thi turn (`turn/start`), hủy turn (`turn/interrupt`) và streaming SSE thời gian thực.
- **Cô lập tài khoản & Tôn trọng giới hạn gói cước**: Mỗi người dùng chỉ sử dụng tài khoản ChatGPT do chính mình ủy quyền; hệ thống không gộp credential cá nhân hoặc xoay vòng danh tính để né rate limit.
- **Thực thi có giới hạn**: Inference chạy trực tiếp, giới hạn đồng thời theo người dùng/tài khoản; tái sử dụng App Server với idle timeout. Không tự chạy lại turn bị gián đoạn. Redis là tùy chọn; worker chỉ dọn dữ liệu theo lô.
- **Dashboard & Playground hiện đại**: Next.js App Router, Tailwind CSS, TanStack Query, Recharts, hỗ trợ Dark/Light theme, SSE streaming và copy mã nguồn.

---

## Yêu cầu hệ thống

- **Node.js**: >= 22 LTS
- **pnpm**: >= 9 (khuyến nghị pnpm 10/12)
- **PostgreSQL**: >= 16
- **Redis**: >= 7 nếu bật profile tùy chọn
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

5. **Owner:** Dùng Owner hiện có. Chỉ với database mới hoàn toàn, chạy lệnh quản trị local sau khi đặt `OWNER_EMAIL` trong `.env`:
   ```bash
   pnpm --filter @nexus/database build
   node --env-file=.env packages/database/dist/provision-owner.js
   ```
   Đây là thao tác CLI rõ ràng, không phải luồng đăng ký qua HTTP. Không đặt lại mật khẩu hay đổi Owner trên database hiện có.

---

## Production: Cloudflare Access + Tunnel

Dùng riêng `docker-compose.prod.yml`, không merge file Compose development. Stack production không publish cổng host, kể cả Nginx, PostgreSQL, Redis, Dashboard và API; Cloudflare Tunnel tạo kết nối đi ra. Không cấu hình port forwarding hoặc origin public bên ngoài stack này.

Điền `.env` theo `.env.example`:

- Giữ nguyên `ENCRYPTION_MASTER_KEY`, credential, volume và database cũ khi nâng cấp. `DATABASE_URL` dùng host `postgres:5432` trong Compose; mật khẩu trong URL phải được URL-encode. Có thể đặt `connection_limit` và `pool_timeout`; mặc định mỗi process dùng 5 connection và chờ pool tối đa 10 giây.
- `APP_URL=https://dashboard.hackerlo.online`, `API_URL=https://api.hackerlo.online`, `CORS_ORIGIN=https://dashboard.hackerlo.online`, `COOKIE_SECURE=true`.
- `CF_ACCESS_ISSUER=https://<team>.cloudflareaccess.com`, `CF_ACCESS_AUD=<Application AUD>`, `TUNNEL_TOKEN=<tunnel token>`.
- `MANAGEMENT_OWNER_ID`: UUID Owner hiện có nếu có nhiều Owner. Nếu email Access khác email Owner, khai báo chính xác `MANAGEMENT_ALLOWED_EMAILS`; không dùng wildcard. Nếu để trống danh sách này, email JWT phải khớp Owner.
- Production Compose bắt buộc `MANAGEMENT_AUTH_MODE=cloudflare`; thiếu cấu hình hợp lệ sẽ từ chối Dashboard/Management API. Không có mật khẩu hoặc session Gateway dự phòng.

Trong Cloudflare tạo hai public hostname của cùng Tunnel:

| Hostname | Service nội bộ | Bảo vệ |
| --- | --- | --- |
| `dashboard.hackerlo.online` | `http://nginx:8080` | Cloudflare Access application trên **toàn bộ hostname**, policy chỉ cho Owner |
| `api.hackerlo.online` | `http://nginx:8081` | Không áp Cloudflare Access; chỉ mở `/v1/*` và `/mcp` |

Backend tự xác minh chữ ký JWT qua JWKS, issuer, audience, thời hạn và email Owner; không tin email header chưa ký. Nginx kiểm tra quyền trước khi phục vụ Dashboard. `/v1/*` chỉ nhận Gateway API Key dạng `Authorization: Bearer sk-nexus-...`; `/mcp` chỉ nhận token quản lý riêng `mcp-nexus-...`. Cookie Access không cấp quyền inference hoặc MCP. Frontend production gọi Management API cùng origin Dashboard.

Khởi chạy trên VPS sau khi tự điền cấu hình:

```bash
# Backup database và volume workspaces trước khi nâng cấp; không dùng down -v.
docker compose -f docker-compose.prod.yml up -d postgres
docker compose -f docker-compose.prod.yml --profile tools run --rm migrations
docker compose -f docker-compose.prod.yml up -d --build
```

Chỉ trên database mới chưa có Owner:

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps api node node_modules/@nexus/database/dist/provision-owner.js
```

Lệnh provisioning đọc `OWNER_EMAIL`, `OWNER_NAME` và từ chối nếu Owner đã tồn tại. Migration hiện tại chỉ bổ sung index cho dọn log; không xóa dữ liệu. Giữ tên project Compose/volume cũ khi nâng cấp để tránh tạo database rỗng ngoài ý muốn. Rollback: khôi phục source/image trước đó và giữ nguyên database/volume; index mới có thể giữ nguyên.

`CODEX_MAX_PROCESSES`, `CODEX_MAX_CONCURRENT_PER_ACCOUNT`, `CODEX_MAX_CONCURRENT_PER_USER`, idle timeout và memory/CPU limit đều có biến môi trường trong `.env.example`. Không tăng concurrency để né quota. Worker không replay turn; request đang chạy nên được kết thúc trước khi thay phiên bản. Thống kê được ghi nền có giới hạn và có thể mất một phần nếu process crash/overload; kiểm tra quyền/key và cập nhật trạng thái 401/429 vẫn thực hiện đồng bộ.

Đăng nhập ChatGPT vẫn theo OAuth chính thức. Browser login của Codex trên VPS có callback loopback riêng; nếu cần, dùng SSH forwarding từ máy cá nhân tới callback localhost của VPS hoặc device flow được OpenAI hỗ trợ. Không public callback loopback port lên Internet. Native provider dùng API key chính thức của provider và không cần App Server.

Chưa cấu hình Cloudflare thật, chưa triển khai VPS, chưa chạy test/benchmark hay xác minh mức tăng hiệu năng. Các tài liệu kiểm thử cũ bên dưới là lịch sử, không phải kết quả của lần thay đổi này. Tham khảo [xác minh JWT Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) và [Tunnel token](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/remote-tunnel-permissions/).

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

Quản lý phiên và checkpoint trên VPS qua **Dashboard → Sessions**. Inference chỉ cần
Base URL, API key và model. Khi phải mở phiên mới, có thể dùng Codex CLI hiện tại
trong cùng thư mục dự án và cung cấp phần tiến độ đã xem lại trên Dashboard.
Xem [Server-managed recovery](docs/SERVER_RECOVERY.md) để biết API, thời hạn lưu,
quyền truy cập và giới hạn phục hồi. [PowerShell handoff](scripts/codex-handoff.ps1)
là tiện ích tùy chọn cho người muốn dùng ghi chú trong workspace.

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


## Cấu hình VPS Hackerlo

Tại `/opt/nexus-gateway`, dùng `.env.production.example` làm mẫu `.env`. Điền secret mạnh và thông tin Cloudflare trên VPS; giữ nguyên khóa mã hóa nếu nhập dữ liệu cũ. Không ghi đè `.env` đang có khi nâng cấp.

- Dashboard/Management: `https://dashboard.hackerlo.online` → Tunnel service `http://nginx:8080`. Access application bảo vệ toàn bộ hostname này.
- API Base URL: `https://api.hackerlo.online/v1`; MCP: `https://api.hackerlo.online/mcp` → service `http://nginx:8081`. Không tạo Access application/policy wildcard bao phủ hostname API.
- `TUNNEL_TOKEN`, `CF_ACCESS_ISSUER`, `CF_ACCESS_AUD` để trống trong mẫu. Thiếu JWT hợp lệ thì Dashboard/Management bị từ chối; không ảnh hưởng cơ chế Bearer key của inference/MCP.
- Connector riêng nằm trong profile `tunnel`, chỉ bật sau khi điền token. Giữ nguyên connector/Tunnel của ứng dụng khác. Nếu tự cấu hình connector ngoài Compose, nó cần truy cập network ingress của stack; không publish cổng host để kết nối.

Sau khi điền `.env` (bao gồm `OWNER_EMAIL` trên database mới), chạy:

```bash
cd /opt/nexus-gateway
docker compose -p nexus-gateway -f docker-compose.prod.yml up -d postgres
docker compose -p nexus-gateway -f docker-compose.prod.yml --profile tools run --rm migrations
docker compose -p nexus-gateway -f docker-compose.prod.yml build api worker web
docker compose -p nexus-gateway -f docker-compose.prod.yml run --rm --no-deps api node node_modules/@nexus/database/dist/provision-owner.js
docker compose -p nexus-gateway -f docker-compose.prod.yml --profile tunnel up -d
```

Bỏ lệnh provision Owner nếu đã có Owner. Không dùng `down -v`. Nginx là router nội bộ duy nhất: SSE không buffer, WebSocket upgrade được giữ, HTTP upstream dùng keep-alive. Frontend gọi Management API cùng origin Dashboard; các port nội bộ không publish ra VPS.

### Bổ sung API và token usage

- `POST /v1/responses/input_tokens`: đếm trước input token qua native upstream nếu hỗ trợ; App Server trả 501, không ước lượng.
- `GET /v1/models/:id`: đọc model của tài khoản được cấp quyền; native provider chuyển tiếp upstream.
- `GET /v1/responses/:id/input_items`: chuyển tiếp native với session affinity; không chuyển state giữa tài khoản.
- `GET /api/v1/usage/tokens?days=30`: Management auth, tổng hợp token đã quan sát và 100 request gần nhất; có thể lọc `accountId`. `/api/v1/usage` và Analytics cũng có tổng token.
- Responses trả `usage`; Chat Completions trả `usage` và hỗ trợ `stream_options.include_usage`. Số liệu chỉ lấy từ upstream; absent là unknown, không phải 0. Cached input nằm trong input; reasoning nằm trong output.
- Native HTTP/SSE/WebSocket ghi nhận usage theo response ID, chống đếm trùng khi truy xuất/replay. Bridge lấy notification token usage của thread riêng cho mỗi request. Tool-boundary hoặc stream ngắt trước khi nhận usage có thể không có số liệu; không suy đoán chi phí hay quota từ token.
- Chưa bổ sung Files upload, embeddings, images generation, audio/realtime hay Conversations API: không có implementation/upstream kiểm chứng trong Gateway hiện tại. App Server không thay thế toàn bộ OpenAI API; `/responses/compact`, response retrieval/cancel và Codex catalog vẫn tùy native provider. Không coi HTTP 200 là bằng chứng đầy đủ.
- Migration `202612110002_inference_usage` chỉ thêm cột/index, giữ nguyên dữ liệu cũ; chỉ request sau nâng cấp mới có token thống kê. Lưu nền có giới hạn nên không dùng thống kê Gateway làm hóa đơn thanh toán.

### Reasoning replay trên App Server bridge

Bridge yêu cầu raw protocol events để chuyển tiếp `reasoning.encrypted_content` do upstream phát ra, chỉ giữ public summary và ciphertext; không trả raw internal content. Ciphertext được liên kết qua hash với API key/tài khoản gốc. Đây là sửa lỗi thiếu trạng thái trong output, không phải xác nhận tương thích đầy đủ với mọi phiên persisted/compaction/hosted tool của upstream. Phiên cũ đã thiếu ciphertext không thể tái tạo từ summary. Native passthrough không bị chuyển đổi. Chưa có kiểm chứng inference end-to-end cho thay đổi này; không tự replay request bị lỗi, không bỏ trạng thái ẩn hoặc đổi tài khoản để ép tiếp tục.
