# EmailRelay

> **Next-Generation B2B SaaS Email Infrastructure**
> 
> EmailRelay is a multi-tenant email relay platform engineered for scale, delivering both transactional and promotional emails with complete tenant isolation. Built on top of **KumoMTA**, it provides robust injection, dynamic DKIM signing, intelligent routing, ISP-specific throttling, and real-time webhook event delivery.

---

## Key Features

- **Multi-Tenant Queue Isolation:** Total separation of queues per tenant and traffic category (e.g., `tenant_1_transactional_gmail` vs `tenant_2_promotional_outlook`). A deferral storm from one tenant's promotional sends will **never** affect another tenant's transactional delivery.
- **ISP-Specific Throttling:** Strict rate limiting enforced directly at the MTA layer (e.g., Gmail limited to 20 concurrent connections and 100 msgs/min).
- **Dynamic DKIM Signing:** Real-time DKIM signature injection via memory-cached 2048-bit RSA keys.
- **Asynchronous Webhook Delivery:** Zero-blocking log hook architecture that batches delivery events into KumoMTA queues and seamlessly dispatches them to a webhook consumer.
- **Automatic Bounce Suppression:** Immediate tracking of hard bounces and blocks, allowing the injection service to preemptively suppress failing addresses.
- **Comprehensive Observability:** Built-in Prometheus metrics tracking send volume, latencies, failure reasons, and suppression lists.

---

## Architecture

```mermaid
flowchart LR
    A[Client/App] -->|POST /send| B(Injection Service)
    B -->|SMTP Injection| C{KumoMTA}
    
    subgraph "MTA Layer (Lua Policy Engine)"
    C --> D[Queue: Tenant 1 Transactional]
    C --> E[Queue: Tenant 2 Promotional]
    end
    
    D -->|SMTP| F[Mailpit / External ISPs]
    E -->|SMTP| F
    
    C -.->|Async HTTP Post| G(Webhook Consumer)
    G -.->|Store Events| H[(SQLite)]
    G -.->|Check Suppressions| B
```

---

## Quick Start

### Prerequisites
- Docker and Docker Compose
- Windows (PowerShell) or Linux/macOS (Bash)

### 1. Clone & Setup
```bash
git clone <repo>
cd email-platform

# On Windows PowerShell:
./scripts/setup.ps1

# On Linux/macOS:
./scripts/setup.sh
```

### 2. Run the Platform
```bash
docker compose up -d --build
```
This will launch:
- **Injection Service** (`:3000`)
- **Webhook Consumer** (`:3001`)
- **KumoMTA HTTP / Admin** (`:8000`)
- **Mailpit UI** (`:8025` - Catch-all for testing)

---

## Testing

### Automated Test Suite
A comprehensive testing script is included to validate tenant routing, ISP throttling, webhook events, and DKIM integration.
```bash
./scripts/test-send.ps1  # (Windows)
./scripts/test-send.sh   # (Linux/macOS)
```

### Manual Testing

**1. Inject a message via API:**
```bash
curl -X POST http://localhost:3000/send \
  -H "Content-Type: application/json" \
  -d '{
    "tenant_id": "tenant_1",
    "api_key": "key-tenant1-abc123",
    "from": "test@example1.com",
    "to": "user@gmail.com",
    "subject": "Welcome to EmailRelay",
    "html": "<h1>Hello World</h1>",
    "category": "transactional"
  }'
```

**2. Verify Webhook Consumer Logs:**
Check the webhook dashboard or suppression lists.
```bash
curl "http://localhost:3001/suppression/list?tenant_id=tenant_1"
```

**3. Check Mailpit:**
Navigate to [http://localhost:8025](http://localhost:8025) to view the delivered email and inspect its headers (e.g., `X-Tenant-ID`, `X-Category`, `DKIM-Signature`).

---

## Monitoring & Metrics

The platform exposes Prometheus-compatible metrics for deep observability.

- **Injection API Metrics:** `http://localhost:3000/metrics`
  - `emails_sent_total{tenant_id, category}`
  - `emails_failed_total{tenant_id, reason}`
  - `email_send_latency_ms{tenant_id}`
- **Webhook Consumer Metrics:** `http://localhost:3001/metrics`
  - `webhook_events_received{tenant_id, event_type}`
  - `suppression_checks_total{tenant_id, result}`

---

## Tenant Configuration

Tenants are configured within the injection service and MTA layer. Default mock configuration:

| Tenant ID | Domain | API Key | DKIM Selector |
|-----------|--------|---------|---------------|
| `tenant_1` | `example1.com` | `key-tenant1-abc123` | `mail` |
| `tenant_2` | `example2.com` | `key-tenant2-def456` | `mail` |

### DKIM Setup

DKIM keys are securely managed. Private keys should be placed in `kumomta/dkim-keys/` (as `.key` files) and are securely mounted as read-only volumes (`/etc/kumomta/dkim/`) inside the KumoMTA container.

**Required Production DNS Records:**
```dns
example1.com TXT "v=spf1 include:emailrelay.ai ~all"
mail._domainkey.example1.com TXT "v=DKIM1; k=rsa; p=<public_key>"
```

---

## Project Structure

```text
email-platform/
├── docker-compose.yml
├── kumomta/
│   ├── Dockerfile
│   ├── init.lua                # KumoMTA entry point and core hooks
│   ├── policy/                 # Lua policies (Routing, Throttling, DKIM)
│   └── dkim-keys/              # Mount directory for DKIM private keys
├── injection-service/          # Node.js/Express SMTP Injection Service
├── webhook-consumer/           # Node.js/Express Webhook Event Processor
└── scripts/
    ├── setup.ps1               # Environment configuration script
    └── test-send.ps1           # End-to-end integration tests
```

---

## Troubleshooting

| Issue | Resolution |
|---------|-------|
| **Connection Refused (`:3000`)** | Run `docker compose ps` to ensure `injection-service` is up and running. |
| **Messages Not In Mailpit** | Inspect MTA logs: `docker compose logs --tail=50 kumomta`. Check for `421` SMTP rejects or DKIM lookup failures. |
| **API Auth Errors (`401`)** | Ensure the `api_key` in the request payload strictly matches the configured tenant API key. |
| **Missing Webhook Events** | Verify the consumer logs: `docker compose logs webhook-consumer`. Ensure the JSON parser correctly validates the inbound schema. |

*Built for high deliverability, reliability, and unparalleled tenant isolation.*
