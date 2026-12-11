#!/usr/bin/env bash
set -euo pipefail

echo "=== Nexus Codex Gateway — Ubuntu 22.04 VPS Installer ==="

if [[ $EUID -ne 0 ]]; then
  echo "Please run as root (sudo ./scripts/install.sh)"
  exit 1
fi

apt-get update -y
apt-get install -y ca-certificates curl gnupg lsb-release openssl ufw

if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
  echo \
    "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
    $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | tee /etc/apt/sources.list.d/docker.list > /dev/null
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

if [[ ! -f .env ]]; then
  cp .env.example .env
  MASTER_KEY=$(openssl rand -hex 32)
  SESSION_SEC=$(openssl rand -hex 32)
  PG_PASS=$(openssl rand -hex 20)
  RD_PASS=$(openssl rand -hex 20)
  sed -i "s|NODE_ENV=development|NODE_ENV=production|g" .env
  sed -i "s|CODEX_MODE=mock|CODEX_MODE=app-server|g" .env
  sed -i "s|COOKIE_SECURE=false|COOKIE_SECURE=true|g" .env
  sed -i "s|0000000000000000000000000000000000000000000000000000000000000000|${MASTER_KEY}|g" .env
  sed -i "s|change_me_minimum_32_characters_session_secret_key|${SESSION_SEC}|g" .env
  sed -i "s|change_me_strong_postgres_password|${PG_PASS}|g" .env
  sed -i "s|change_me_strong_redis_password|${RD_PASS}|g" .env
  echo "Generated .env with strong random secrets. Please update DOMAIN, APP_URL, API_URL, and SIWC_CLIENT_ID."
fi

echo "Installation complete. Next: edit .env and run ./scripts/deploy.sh"
