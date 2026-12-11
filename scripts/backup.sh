#!/usr/bin/env bash
set -euo pipefail

set -a
source .env
set +a

BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y%m%d_%H%M%S)
FILE="${BACKUP_DIR}/nexus_codex_${STAMP}.sql.gz"

echo "Creating PostgreSQL backup at $FILE..."
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$FILE"
echo "Backup complete: $FILE"
