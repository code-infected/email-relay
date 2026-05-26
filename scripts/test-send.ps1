$INJECTION_URL = "http://localhost:3000"
$MAILPIT_URL = "http://localhost:8025"
$WEBHOOK_URL = "http://localhost:3001"

$testsPassed = 0
$testsFailed = 0

function Check {
    param($desc, $scriptBlock)
    try {
        $result = & $scriptBlock
        if ($result) {
            Write-Host "  [PASS] $desc"
            $script:testsPassed++
        } else {
            Write-Host "  [FAIL] $desc"
            $script:testsFailed++
        }
    } catch {
        Write-Host "  [FAIL] $desc - Error: $_"
        $script:testsFailed++
    }
}

Write-Host "--- Health Checks ---"
Check "Injection service health" { (Invoke-WebRequest -Uri "$INJECTION_URL/health" -ErrorAction SilentlyContinue).StatusCode -eq 200 }
Check "Webhook consumer health" { (Invoke-WebRequest -Uri "$WEBHOOK_URL/health" -ErrorAction SilentlyContinue).StatusCode -eq 200 }
Check "Mailpit reachable" { (Invoke-WebRequest -Uri "$MAILPIT_URL/api/v1/info" -ErrorAction SilentlyContinue).StatusCode -eq 200 }

Write-Host "`n--- Tenant 1: Transactional Send ---"
$body1 = @{
    tenant_id = "tenant_1"
    api_key = "key-tenant1-abc123"
    from = "billing@example1.com"
    to = "user@gmail.com"
    subject = "Your Invoice #1234 - Payment Received"
    html = "<h1>Payment Confirmed</h1><p>Thank you for your payment of `$49.99.</p>"
    category = "transactional"
} | ConvertTo-Json

$res1 = Invoke-RestMethod -Uri "$INJECTION_URL/send" -Method Post -Body $body1 -ContentType "application/json"
$t1_msg_id = $res1.message_id
Write-Host "  Tenant 1 message ID: $t1_msg_id"
Check "Tenant 1 send returned success" { $res1.success -eq $true }

Write-Host "`n--- Tenant 2: Promotional Send ---"
$body2 = @{
    tenant_id = "tenant_2"
    api_key = "key-tenant2-def456"
    from = "marketing@example2.com"
    to = "user@outlook.com"
    subject = "Summer Sale - 30% Off All Plans"
    html = "<h1>Summer Sale!</h1><p>Get 30% off all plans this month.</p>"
    text = "Summer Sale! Get 30% off all plans this month."
    category = "promotional"
} | ConvertTo-Json

$res2 = Invoke-RestMethod -Uri "$INJECTION_URL/send" -Method Post -Body $body2 -ContentType "application/json"
$t2_msg_id = $res2.message_id
Write-Host "  Tenant 2 message ID: $t2_msg_id"
Check "Tenant 2 send returned success" { $res2.success -eq $true }

Write-Host "`n--- Mailpit Verification ---"
Start-Sleep -Seconds 3
$mailpit = Invoke-RestMethod -Uri "$MAILPIT_URL/api/v1/messages" -ErrorAction SilentlyContinue
Check "Messages received in Mailpit" { $mailpit.messages_count -gt 0 }

Write-Host "`n--- Webhook Consumer Verification ---"
$wh1 = Invoke-RestMethod -Uri "$WEBHOOK_URL/events?tenant_id=tenant_1"
Check "Webhook events stored for tenant 1" { $wh1.count -gt 0 }

$wh2 = Invoke-RestMethod -Uri "$WEBHOOK_URL/events?tenant_id=tenant_2"
Check "Webhook events stored for tenant 2" { $wh2.count -gt 0 }

Write-Host "`n============================================"
Write-Host "  Test Results: $testsPassed passed, $testsFailed failed"
Write-Host "============================================"
