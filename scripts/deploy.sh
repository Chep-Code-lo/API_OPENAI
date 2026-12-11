#!/usr/bin/env bash
set -euo pipefail

if [[ ! -f .env ]]; then
  echo "ERROR: .env file not found. Copy .env.example to .env first."
  exit 1
fi

set -a
source .env
set +a

if [[ "${NODE_ENV:-}" != "production" ]]; then
  echo "WARNING: NODE_ENV is not set to production in .env"
fi

echo "Building and starting Nexus Codex Gateway..."
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d postgres redis

echo "Waiting for PostgreSQL..."
sleep 5

echo "Running database migrations..."
docker compose -f docker-compose.prod.yml run --rm api npx prisma migrate deploy --schema=packages/database/prisma/schema.prisma

echo "Starting all services..."
docker compose -f docker-compose.prod.yml up -d

./scripts/healthcheck.sh
