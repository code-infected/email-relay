# EmailRelay Architecture

## 1. API Layer

**Framework: Express** — minimal overhead for a passthrough service that should never become a bottleneck. NestJS adds DI complexity with no benefit for a 3-route service. Fastify would be faster but the bottleneck is the MTA, not HTTP parsing.

**Auth:** API keys (not JWT). JWTs require a signing server, refresh flows, and expire — none of which make sense for machine-to-machine SMTP injection. A 32-byte random key hashed with bcrypt at rest, sent in the `X-API-Key` header, looked up in memory (Redis in production). Key scopes: `send` (inject messages), `read` (delivery status), `admin` (tenant config). Promotional senders get `send` only; transactionals get `send+read`.

**Rate limiting:** Token bucket per tenant (10 req/s burst, 2 req/s sustained), Redis-backed. HTTP 429 with `Retry-After` header. Separate refill rates for transactional (higher) vs promotional (lower).

**Validation:** Zod schemas on every endpoint. Returns 400 with flattened field errors. Multipart attachments via `multer` with size caps (10MB total, 5MB per attachment).

**Endpoints:**
- `POST /send` — single message
- `POST /batch` — up to 100 messages, same tenant, processed sequentially
- `POST /templates` — store template, reference by ID in `/send` (reduces payload size for high-volume senders)

## 2. Tenant Provisioning Flow

```
Signup → Create PG record → Generate API key (bcrypt) → 
Register domain → Generate DKIM (2048-bit RSA) →
Store private key in Vault → Return DNS records →
Poll DNS for verification → Enable sending
```

**DNS records returned to customer:**
```
example.com  TXT  "v=spf1 include:emailrelay.ai ~all"
s1._domainkey.example.com  TXT  "v=DKIM1; k=rsa; p=<pubkey>"
bounce.example.com  MX 10  bounce.emailrelay.ai
```

**DNS verification:** Background worker checks TXT records every 60s using `dns.resolveTxt()`. Tenant stays in `pending_dns` state until SPF and DKIM records are verified. 72-hour timeout before automatic deactivation.

**DKIM generation:** `crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })`. Public key stored in plaintext (it's public by design). Private key goes to Vault at path `secret/dkim/{tenant_id}/{domain}/{selector}`.

**Key storage:** HashiCorp Vault (or AWS KMS for AWS-native deployments). Keys never touch the database, environment variables, or config files.

## 3. MTA Layer

**Deployment:** Dockerized KumoMTA instances behind an internal load balancer. Shared Lua policy repo mounted as a read-only volume. No config reload needed — Lua is interpreted at hook time.

**Queue architecture:** `{tenant_id}_{category}_{isp}`. Examples: `tenant_1_transactional_gmail`, `tenant_2_promotional_outlook`. This ensures:
1. Tenant A's Gmail deferral doesn't queue-block Tenant B's Gmail mail
2. Promotional backlogs don't delay transactional sends
3. ISP-specific throttling applies at queue level, not globally

**Multi-tenancy in Lua:** When a message arrives via HTTP injection, the `X-Tenant-ID` header is read and stored as message metadata via `msg:set_meta('tenant_id', value)`. The `tenant-routing.lua` policy extracts the recipient domain, maps it to an ISP category, and sets the queue name. DKIM signing happens before routing so the signature covers the original headers.

**IP pool design:**
- Tier 1 (10K+/day): Dedicated IPs, warmup-managed
- Tier 2 (1K-10K/day): Small shared pool (5 IPs)
- Tier 3 (<1K/day): Large shared pool (20 IPs)
- Transactional and promotional traffic always on separate pools — never mix on the same IP

**Traffic separation:** Transactional queues get priority scheduling in KumoMTA (processed first during queue sweep). Promotional queues have lower max connections per IP.

## 4. Deliverability Layer

**Bounce classification:** Lua policy classifies SMTP responses at delivery time, but the webhook consumer does secondary classification using DSN codes:

| Code | Classification | Action |
|------|---------------|--------|
| 5.1.1, 5.1.2, 5.2.1 | Hard bounce | Suppress immediately |
| 4.2.2, 4.7.1 | Soft bounce | Retry, suppress after 5 attempts |
| 5.7.1 | Block | Throttle tenant-destination pair |

**Suppression lists:** Two-tier — global (spam traps, known blacklisted addresses, role accounts like `postmaster@`, `abuse@`) and per-tenant (hard bounces, unsubscribes, FBL complaints). Hard bounces auto-suppress. API endpoint for manual add/remove.

**FBL processing:** Register with Gmail Postmaster Tools, Yahoo Complaint Feedback Loop, Outlook SNDS. Incoming ARF emails parsed by a dedicated consumer — extract `Original-Recipient`, match to tenant, suppress. Alert tenant when complaint rate exceeds 0.1% (Gmail threshold for blocking).

**IP warmup:** New IPs start at 100 emails/day, doubling every 3 days if bounce rate <3% and complaint rate <0.1%. Full volume at day 28. Automated via a cron that adjusts per-IP rate limits in the Lua throttle policy.

**Per-ISP throttling (enforced in Lua):**
- Gmail: 20 concurrent, 100/min — strictest, 24h penalty on violation
- Yahoo: 10 concurrent, 50/min — lower tolerance for bulk
- Outlook: 15 concurrent, 75/min — moderate, better with dedicated IPs
- Others: 25 concurrent, 150/min — conservative default

## 5. Event & Analytics Pipeline

**Flow:**
```
KumoMTA → Webhook POST → Ingestion Service → Kafka → 
Flink (enrich/aggregate) → TimescaleDB (hot, 7d) → 
S3 + Athena (cold, 90d+) → GraphQL API
```

**Data stores:**
- **TimescaleDB (hot):** Hypertable on `timestamp`, compression (90%+ space savings on delivery events). Fast range queries for dashboards.
- **S3 + Athena (cold):** Events older than 7 days offloaded as Parquet. Athena queries are slower but cheap for infrequent access.
- **Redis:** Real-time aggregates (delivery rate, bounce rate, queue depth per tenant). Updated on each event, queried by dashboard API. Sub-second responses.
- **Elasticsearch:** Optional — full-text search on email content for compliance/audit.

**Why not ClickHouse for hot storage:** TimescaleDB is PostgreSQL-native — reuses existing PG skills, supports JOINs with tenant/customer tables. ClickHouse is faster for pure analytics but adds operational complexity at this scale (10M/day). Switch at 100M+/day.

## 6. Secret Management

**DKIM private keys** are the crown jewels — losing them means you cannot re-sign, and leaking them lets anyone forge your tenant's email.

- **Storage:** HashiCorp Vault at `secret/dkim/{tenant_id}/{domain}/{selector}`
- **Access:** KumoMTA init.lua fetches keys via HTTP API at startup, caches in Lua table for 1 hour
- **Rotation:** Generate new keypair → publish new selector (s2) → both selectors active during DNS TTL → switch signing to new key → remove old selector
- **Audit:** Vault audit log records every key access — correlate with KumoMTA logs for anomaly detection

**Why not alternatives:**
- Database: Keys leak through backups, slow access on hot path
- Environment variables: Visible in `/proc/{pid}/environ`, hard to rotate without restart
- Config files: Committed to git accidentally, permission drift over time

## 7. Scale Path

**Current capacity:** 1 KumoMTA instance ≈ 1M emails/day. 100 tenants, 10M total/day. Peak 100-200 emails/sec.

**Bottleneck #1 — KumoMTA CPU (at ~1M/day per instance):**
Lua policy execution becomes CPU-bound. Each message calls tenant-routing, DKIM signing, and throttle evaluation. At 200 msg/s, message parsing + Lua overhead saturates a single core.
*Fix:* Shard tenants across KumoMTA instances by `tenant_id % N`. Consistent hashing minimizes reshuffling. At 10M/day, run 15 instances (N+5 for headroom).

**Bottleneck #2 — PostgreSQL writes (at ~10M/day):**
200 events/sec (delivery, bounce, open, click) hitting a single PG writer. Even with pipelining, PG's ~1000 txn/sec ceiling is hit.
*Fix:* Batch webhook inserts — collect 1000 events or flush every 500ms, whichever comes first. One multi-row INSERT per batch: `INSERT INTO delivery_events VALUES (...), (...), ...` — reduces write load by 1000x. Switch to TimescaleDB hypertable for automatic partitioning by time.

**Bottleneck #3 — Webhook consumer blocking KumoMTA (at any scale):**
If customer webhooks are slow, KumoMTA blocks waiting for `POST /webhook` to return.
*Fix:* Insert an async queue (SQS/RabbitMQ) between KumoMTA and the webhook consumer. KumoMTA writes events to the queue (sub-millisecond), consumer reads independently. Implement circuit breaker — if consumer is more than 10K events behind, shed load by dropping non-critical events (opens/clicks).

**Bottleneck #4 — IP reputation (at ~50M/day):**
Shared IP pools see mixed tenant reputation. One spam complaint affects all tenants on that IP.
*Fix:* Dedicated IPs for tenants sending >10K/day. Separate pools for transactional vs promotional. Automated IP rotation — if an IP's complaint rate exceeds 0.1%, pause it and redistribute traffic.

**At 100M emails/day:**
- 15-20 KumoMTA instances, load-balanced by tenant hash
- Separate control plane (API, provisioning, billing) from data plane (MTA, queues, IPs)
- Multi-region: US-east, EU-west, AP-southeast for data residency compliance
- Kafka replacing SQS (SQS has 256KB payload limit, 10/sec FIFO ceiling)
- ClickHouse replacing TimescaleDB (columnar storage, 10x faster aggregations at scale)
- Dedicated deliverability engineer managing reputation, warmup schedules, ISP relations

## 8. Implementation Notes

### DKIM Key Security
In production, private keys are stored in HashiCorp Vault at `secret/dkim/{tenant_id}/{domain}/{selector}`. For local development, keys are generated on first run using 2048-bit RSA and stored with 600 permissions in a gitignored directory. Keys are loaded at KumoMTA startup and cached in memory for 1 hour.

### Throttle Enforcement
ISP-specific throttle limits are enforced at the KumoMTA queue layer via the `get_queue_config` hook. Queue names follow the pattern `{tenant_id}_{category}_{isp}`, and the hook extracts these components to look up the appropriate `max_concurrent_connections` and `max_message_rate` for each ISP. This ensures Gmail deferrals don't affect Yahoo or Outlook traffic, even within the same tenant.

### Webhook Delivery Architecture
Webhook events are batched (100 events or 500ms, whichever comes first) and delivered asynchronously using KumoMTA's `spawn_task` API. This prevents slow customer webhooks from blocking email delivery. If the webhook consumer is unavailable, events are queued in-memory (max 10K) and dropped with a warning if the queue fills.

### Bounce Suppression Strategy
Hard bounces (5.1.1, 5.1.2, 5.2.1) and blocks (5.7.1) trigger automatic suppression. The injection service checks the suppression list before accepting messages. Soft bounces (4.2.2, 4.7.1) are retried 3 times over 15 minutes before suppression. Tenants can query and manage their suppression list via API.

### SQLite Write Optimization
The webhook consumer uses batched writes to SQLite: events accumulate in memory and flush every 1000 writes or 500ms. This reduces disk I/O by 1000x compared to per-event writes. For production at 10M+ events/day, migrate to TimescaleDB for better concurrency and partitioning.

### Testing & Validation
The test suite verifies:
- DKIM signatures are present and use rsa-sha256
- Throttle limits are enforced (max 20 concurrent to Gmail)
- Bounce suppression prevents re-sending to bad addresses
- Webhook batching delivers 100 events per POST
- API authentication rejects invalid keys
