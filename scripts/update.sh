#!/usr/bin/env bash
set -euo pipefail

echo "Backing up database before update..."
./scripts/backup.sh

echo "Pulling latest code..."
git pull --ff-only

echo "Rebuilding and restarting services..."
./scripts/deploy.sh
