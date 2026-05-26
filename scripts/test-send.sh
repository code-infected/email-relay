#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"

echo "============================================"
echo "  EmailRelay MTA Integration - Smoke Test"
echo "============================================"
echo ""

INJECTION_URL="${INJECTION_URL:-http://localhost:3000}"
MAILPIT_URL="${MAILPIT_URL:-http://localhost:8025}"
WEBHOOK_URL="${WEBHOOK_URL:-http://localhost:3001}"

TESTS_PASSED=0
TESTS_FAILED=0

check() {
  local desc="$1"
  shift
  if "$@" > /dev/null 2>&1; then
    echo "  [PASS] $desc"
    TESTS_PASSED=$((TESTS_PASSED + 1))
  else
    echo "  [FAIL] $desc"
    TESTS_FAILED=$((TESTS_FAILED + 1))
  fi
}

echo "--- Health Checks ---"
check "Injection service health" curl -sf "$INJECTION_URL/health"
check "Webhook consumer health" curl -sf "$WEBHOOK_URL/health"
check "Mailpit reachable" curl -sf "$MAILPIT_URL/api/v1/info"

echo ""
echo "--- Tenant 1: Transactional Send ---"
T1_RESPONSE=$(curl -sf -X POST "$INJECTION_URL/send" \
  -H "Content-Type: application/json" \
  -d '{
    "tenant_id": "tenant_1",
    "api_key": "key-tenant1-abc123",
    "from": "billing@example1.com",
    "to": "user@gmail.com",
    "subject": "Your Invoice #1234 - Payment Received",
    "html": "<h1>Payment Confirmed</h1><p>Thank you for your payment of $49.99.</p>",
    "category": "transactional"
  }')
T1_MESSAGE_ID=$(echo "$T1_RESPONSE" | grep -o '"message_id":"[^"]*"' | cut -d'"' -f4)
echo "  Tenant 1 message ID: $T1_MESSAGE_ID"
check "Tenant 1 send returned success" echo "$T1_RESPONSE" | grep -q '"success":true'

echo ""
echo "--- Tenant 2: Promotional Send ---"
T2_RESPONSE=$(curl -sf -X POST "$INJECTION_URL/send" \
  -H "Content-Type: application/json" \
  -d '{
    "tenant_id": "tenant_2",
    "api_key": "key-tenant2-def456",
    "from": "marketing@example2.com",
    "to": "user@outlook.com",
    "subject": "Summer Sale - 30% Off All Plans",
    "html": "<h1>Summer Sale!</h1><p>Get 30% off all plans this month.</p>",
    "text": "Summer Sale! Get 30% off all plans this month.",
    "category": "promotional"
  }')
T2_MESSAGE_ID=$(echo "$T2_RESPONSE" | grep -o '"message_id":"[^"]*"' | cut -d'"' -f4)
echo "  Tenant 2 message ID: $T2_MESSAGE_ID"
check "Tenant 2 send returned success" echo "$T2_RESPONSE" | grep -q '"success":true'

echo ""
echo "--- Mailpit Verification ---"
sleep 3
MAILPIT_MESSAGES=$(curl -sf "$MAILPIT_URL/api/v1/messages" 2>/dev/null || echo '{"messages_count":0}')
check "Messages received in Mailpit" echo "$MAILPIT_MESSAGES" | grep -q '"messages_count":[1-9]'

echo ""
echo "--- DKIM Signature Verification ---"

# Get the first message from Mailpit
MESSAGE_ID_API=$(curl -sf "$MAILPIT_URL/api/v1/messages" | \
  grep -o '"ID":"[^"]*"' | head -1 | cut -d'"' -f4)

if [ -n "$MESSAGE_ID_API" ]; then
  # Fetch raw message source
  RAW_MESSAGE=$(curl -sf "$MAILPIT_URL/api/v1/message/$MESSAGE_ID_API/raw")
  
  # Check if DKIM-Signature header exists
  if echo "$RAW_MESSAGE" | grep -q "DKIM-Signature:"; then
    echo "  [PASS] DKIM-Signature header present"
    TESTS_PASSED=$((TESTS_PASSED + 1))
    
    # Extract selector and domain
    DKIM_SELECTOR=$(echo "$RAW_MESSAGE" | grep "DKIM-Signature:" | grep -o "s=[^;]*" | cut -d'=' -f2)
    DKIM_DOMAIN=$(echo "$RAW_MESSAGE" | grep "DKIM-Signature:" | grep -o "d=[^;]*" | cut -d'=' -f2)
    
    echo "  DKIM selector: $DKIM_SELECTOR"
    echo "  DKIM domain: $DKIM_DOMAIN"
    
    # Verify signature algorithm
    if echo "$RAW_MESSAGE" | grep "DKIM-Signature:" | grep -q "a=rsa-sha256"; then
      echo "  [PASS] Correct algorithm (rsa-sha256)"
      TESTS_PASSED=$((TESTS_PASSED + 1))
    else
      echo "  [FAIL] Wrong algorithm or missing"
      TESTS_FAILED=$((TESTS_FAILED + 1))
    fi
    
    # Verify canonicalization
    if echo "$RAW_MESSAGE" | grep "DKIM-Signature:" | grep -q "c=relaxed/relaxed"; then
      echo "  [PASS] Correct canonicalization (relaxed/relaxed)"
      TESTS_PASSED=$((TESTS_PASSED + 1))
    else
      echo "  [FAIL] Wrong canonicalization"
      TESTS_FAILED=$((TESTS_FAILED + 1))
    fi
  else
    echo "  [FAIL] No DKIM-Signature header found"
    TESTS_FAILED=$((TESTS_FAILED + 1))
  fi
else
  echo "  [SKIP] Could not fetch message from Mailpit"
fi

echo ""
echo "--- Webhook Consumer Verification ---"
check "Webhook events stored for tenant 1" curl -sf "$WEBHOOK_URL/events?tenant_id=tenant_1" | grep -q '"count":[1-9]'
check "Webhook events stored for tenant 2" curl -sf "$WEBHOOK_URL/events?tenant_id=tenant_2" | grep -q '"count":[1-9]'
if [ -n "$T1_MESSAGE_ID" ]; then
  check "Events by message ID" curl -sf "$WEBHOOK_URL/events/$T1_MESSAGE_ID" | grep -q '"count":[1-9]'
fi

echo ""
echo "--- DKIM Validation ---"
if command -v openssl &> /dev/null; then
  echo "  DKIM keys present for tenant1: $(test -f kumomta/dkim-keys/tenant1.private && echo yes || echo no)"
  echo "  DKIM keys present for tenant2: $(test -f kumomta/dkim-keys/tenant2.private && echo yes || echo no)"
fi

echo ""
echo "--- Authentication Tests ---"
check "Reject missing API key" curl -s -o /dev/null -w "%{http_code}" -X POST "$INJECTION_URL/send" \
  -H "Content-Type: application/json" \
  -d '{"from":"a@b.com","to":"c@d.com","subject":"test","html":"<p>test</p>","category":"transactional","tenant_id":"tenant_1"}' | grep -q "401"
check "Reject invalid API key" curl -s -o /dev/null -w "%{http_code}" -X POST "$INJECTION_URL/send" \
  -H "Content-Type: application/json" \
  -d '{"api_key":"bad-key","tenant_id":"tenant_1","from":"a@b.com","to":"c@d.com","subject":"test","html":"<p>test</p>","category":"transactional"}' | grep -q "403"

echo ""
echo "============================================"
echo "  Test Results: $TESTS_PASSED passed, $TESTS_FAILED failed"
echo "============================================"

if [ $TESTS_FAILED -gt 0 ]; then
  exit 1
fi
exit 0
