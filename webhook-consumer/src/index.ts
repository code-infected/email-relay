import express from 'express';
import { parseWebhookPayload } from './parser';
import { EventStore } from './storage';
import { metrics } from './metrics';

const app = express();
const PORT = parseInt(process.env.PORT || '3001', 10);

app.use(express.json({ limit: '1mb' }));

const eventStore = new EventStore('/data/events.db');

app.post('/webhook', async (req, res) => {
  const startTime = Date.now();

  try {
    const events = Array.isArray(req.body) ? req.body : [req.body];

    let stored = 0;
    let duplicates = 0;

    for (const rawEvent of events) {
      try {
        const parsed = parseWebhookPayload(rawEvent);

        const isDup = await eventStore.isDuplicate(parsed.message_id, parsed.event_type);
        if (isDup) {
          duplicates++;
          continue;
        }

        const wasStored = await eventStore.store(parsed);
        if (wasStored) {
          stored++;
          
          metrics.increment('webhook_events_received', 1, {
            tenant_id: parsed.tenant_id,
            event_type: parsed.event_type
          });
          
          console.log(
            `[EVENT] tenant=${parsed.tenant_id} type=${parsed.event_type} ` +
            `status=${parsed.status} msg=${parsed.message_id} recipient=${parsed.recipient}`
          );
        } else {
          duplicates++;
        }
      } catch (parseErr) {
        console.warn('[WEBHOOK] Failed to parse event:', parseErr);
      }
    }

    const elapsed = Date.now() - startTime;
    
    metrics.gauge('webhook_batch_size', events.length);
    
    res.status(200).json({
      received: events.length,
      stored,
      duplicates,
      elapsed_ms: elapsed,
    });
  } catch (err) {
    console.error('[WEBHOOK] Error processing webhook:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/events', async (req, res) => {
  const tenantId = (req.query.tenant_id as string) || 'tenant_1';
  const limit = parseInt((req.query.limit as string) || '50', 10);
  const events = await eventStore.queryByTenant(tenantId, Math.min(limit, 500));
  res.json({ tenant_id: tenantId, count: events.length, events });
});

app.get('/events/:messageId', async (req, res) => {
  const events = await eventStore.queryByMessageId(req.params.messageId);
  res.json({ message_id: req.params.messageId, count: events.length, events });
});

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'webhook-consumer' });
});

app.get('/metrics', (_req, res) => {
  res.set('Content-Type', 'text/plain');
  res.send(metrics.exportPrometheus());
});

app.get('/suppression/check', async (req, res) => {
  const tenantId = req.query.tenant_id as string;
  const email = req.query.email as string;
  
  if (!tenantId || !email) {
    res.status(400).json({ error: 'tenant_id and email required' });
    return;
  }
  
  const suppressed = await eventStore.shouldSuppress(tenantId, email);
  
  metrics.increment('suppression_checks_total', 1, {
    tenant_id: tenantId,
    result: suppressed ? 'suppressed' : 'allowed'
  });
  
  res.json({ tenant_id: tenantId, email, suppressed });
});

app.get('/suppression/list', async (req, res) => {
  const tenantId = req.query.tenant_id as string;
  if (!tenantId) {
    res.status(400).json({ error: 'tenant_id required' });
    return;
  }
  
  await eventStore['ready'];
  const stmt = eventStore['db']!.prepare(
    'SELECT email, reason, bounce_type, suppressed_at FROM suppression_list WHERE tenant_id = ? ORDER BY suppressed_at DESC LIMIT 500'
  );
  stmt.bind([tenantId]);
  
  const rows: any[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  
  res.json({ tenant_id: tenantId, count: rows.length, suppressed: rows });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Webhook consumer listening on port ${PORT}`);
});
