#!/usr/bin/env pwsh
# scripts/setup.ps1 - Windows PowerShell equivalent of setup.sh

$ProjectRoot = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
Set-Location $ProjectRoot

Write-Host "============================================"
Write-Host "  EmailRelay MTA Integration - Setup"
Write-Host "============================================"
Write-Host ""

Write-Host "[1/5] Checking DKIM keys..."
if (-not (Test-Path "kumomta/dkim-keys/tenant1.private")) {
  Write-Host "  Generating DKIM keys via Node.js..."
  node kumomta/dkim-keys/generate-keys.mjs
}
if (-not (Test-Path "kumomta/dkim-keys/tenant2.private")) {
  Write-Host "  ERROR: DKIM keys missing. Run generate-keys.mjs manually."
  exit 1
}

Write-Host "[2/5] Installing Node.js dependencies..."
if (Test-Path "injection-service/package.json") {
  Push-Location injection-service
  npm install --silent
  Pop-Location
}
if (Test-Path "webhook-consumer/package.json") {
  Push-Location webhook-consumer
  npm install --silent
  Pop-Location
}

Write-Host "[3/5] Building Docker images..."
docker compose build --parallel

Write-Host "[4/5] Starting services..."
docker compose up -d

Write-Host "[5/5] Waiting for services..."
Start-Sleep -Seconds 5
Write-Host "  Check health at: http://localhost:3000/health"

Write-Host ""
Write-Host "============================================"
Write-Host "  Setup Complete!"
Write-Host "============================================"
Write-Host ""
Write-Host "  Mailpit UI:       http://localhost:8025"
Write-Host "  Injection API:    http://localhost:3000"
Write-Host "  Webhook Consumer: http://localhost:3001"
Write-Host ""
Write-Host "  Run: docker compose logs --tail=50 -f"
