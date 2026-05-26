#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"

echo "============================================"
echo "  EmailRelay MTA Integration - Setup"
echo "============================================"

echo ""
echo "[1/5] Generating DKIM keys if missing..."
node kumomta/dkim-keys/generate-keys.mjs

chmod 0600 kumomta/dkim-keys/*.private 2>/dev/null || true
echo "  DKIM key permissions set to 0600"

echo ""
echo "[2/5] Installing Node.js dependencies..."
if [ -d "injection-service" ]; then
  echo "  Installing injection-service dependencies..."
  cd injection-service && npm install --silent && cd ..
fi
if [ -d "webhook-consumer" ]; then
  echo "  Installing webhook-consumer dependencies..."
  cd webhook-consumer && npm install --silent && cd ..
fi

echo ""
echo "[3/5] Building Docker images..."
docker compose build --parallel

echo ""
echo "[4/5] Starting services..."
docker compose up -d

echo ""
echo "[5/5] Waiting for services to be healthy..."
echo "  Waiting for injection-service..."
for i in $(seq 1 30); do
  if curl -sf http://localhost:3000/health > /dev/null 2>&1; then
    echo "  injection-service is ready"
    break
  fi
  sleep 2
done

echo "  Waiting for webhook-consumer..."
for i in $(seq 1 30); do
  if curl -sf http://localhost:3001/health > /dev/null 2>&1; then
    echo "  webhook-consumer is ready"
    break
  fi
  sleep 2
done

echo "  Waiting for Mailpit..."
for i in $(seq 1 30); do
  if curl -sf http://localhost:8025/api/v1/info > /dev/null 2>&1; then
    echo "  Mailpit is ready"
    break
  fi
  sleep 2
done

echo ""
echo "============================================"
echo "  Setup Complete!"
echo "============================================"
echo ""
echo "  Mailpit UI:       http://localhost:8025"
echo "  Injection API:    http://localhost:3000"
echo "  Webhook Consumer: http://localhost:3001"
echo ""
echo "  Run smoke tests:  ./scripts/test-send.sh"
echo ""
