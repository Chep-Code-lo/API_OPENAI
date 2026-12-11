# Hướng dẫn Triển khai Production trên Ubuntu 22.04 VPS

## 1. Chuẩn bị VPS

- Hệ điều hành: **Ubuntu 22.04 LTS (x86_64)**
- Tên miền (ví dụ `codex.example.com`) đã trỏ bản ghi A về IP của VPS.
- Quyền `root` hoặc `sudo`.

## 2. Cài đặt Docker & Cấu hình ban đầu

```bash
git clone <your-repo-url> nexus-codex-gateway
cd nexus-codex-gateway
chmod +x scripts/*.sh
sudo ./scripts/install.sh
```

Script `install.sh` sẽ:
- Cài đặt Docker Engine & Docker Compose plugin.
- Mở firewall UFW cho SSH (22), HTTP (80) và HTTPS (443).
- Tạo `.env` từ `.env.example` với các khóa bí mật ngẫu nhiên mạnh và đặt `NODE_ENV=production`, `CODEX_MODE=app-server`, `COOKIE_SECURE=true`.

## 3. Cập nhật cấu hình tên miền & OAuth

Chỉnh sửa `.env`:
```env
APP_URL=https://codex.example.com
API_URL=https://codex.example.com
NEXT_PUBLIC_API_URL=https://codex.example.com
CORS_ORIGIN=https://codex.example.com
DOMAIN=codex.example.com
CERTBOT_EMAIL=admin@example.com
```

## 4. Cấp chứng chỉ HTTPS (Let's Encrypt)

Cấp chứng chỉ SSL bằng Certbot trước khi khởi động Nginx HTTPS, sau đó liên kết vào `/etc/letsencrypt/live/nexus/` (hoặc cập nhật đường dẫn trong `infrastructure/nginx/nginx.conf`).

## 5. Khởi chạy Production

```bash
./scripts/deploy.sh
```

## 6. Sao lưu, Khôi phục & Cập nhật

Sau khi deploy, thêm tài khoản trên **Accounts → Add Account → Lấy link + mã
đăng nhập**. Mở link OpenAI và nhập mã trên máy cá nhân; Gateway trên server
sẽ nhận kết quả. Luồng đăng nhập trình duyệt local cần callback về máy chạy
backend nên không dùng trực tiếp từ máy cá nhân khi backend ở VPS.

Tại **API Keys**, chọn nhiều tài khoản của bạn để dùng chung một key và đặt
tài khoản mặc định. Base URL trên máy cá nhân là `https://<domain>/v1`.

- **Sao lưu PostgreSQL:** `./scripts/backup.sh` (tạo file `.sql.gz` trong `./backups`).
- **Khôi phục PostgreSQL:** `./scripts/restore.sh ./backups/<file>.sql.gz`
- **Cập nhật phiên bản mới:** `./scripts/update.sh` (tự động sao lưu trước khi pull và rebuild).
- **Kiểm tra sức khỏe:** `./scripts/healthcheck.sh`
