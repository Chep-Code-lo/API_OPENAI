#!/usr/bin/env bash
set -euo pipefail

API_URL="${API_URL:-http://localhost:4000}"

echo "Checking API health..."
curl -fsS "${API_URL}/health"
echo ""
echo "Checking API readiness..."
curl -fsS "${API_URL}/ready"
echo ""
echo "All health checks passed."
