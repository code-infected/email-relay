import { z } from 'zod';

export type EventType = 'delivery' | 'bounce' | 'deferred' | 'failed' | 'opened' | 'clicked';
export type BounceType = 'hard' | 'soft' | 'block' | 'unknown';
export type EventStatus = 'success' | 'failed' | 'deferred' | 'bounced' | 'opened' | 'clicked';

export interface DeliveryEvent {
  tenant_id: string;
  message_id: string;
  recipient: string;
  event_type: EventType;
  status: EventStatus;
  bounce_type?: BounceType;
  reason?: string;
  timestamp: string;
  raw_event: Record<string, unknown>;
}

const webhookEventSchema = z.object({
  tenant_id: z.string().optional(),
  message_id: z.string().optional(),
  id: z.string().optional(),
  recipient: z.string().optional(),
  to: z.string().optional(),
  event_type: z.string().optional(),
  type: z.string().optional(),
  status: z.string().optional(),
  bounce_classification: z.string().optional(),
  reason: z.string().optional(),
  timestamp: z.any().optional(),
  date: z.any().optional(),
  domain: z.string().optional(),
  source_address: z.any().optional(),
  queue: z.string().optional(),
});

export function parseWebhookPayload(body: unknown): DeliveryEvent {
  const parsed = webhookEventSchema.parse(body);

  const tenantId = parsed.tenant_id || extractTenantFromQueue(parsed.queue) || 'unknown';
  const recipient = parsed.recipient || parsed.to || 'unknown';
  const timestamp = parsed.timestamp || parsed.date || new Date().toISOString();
  
  const rawType = parsed.event_type || parsed.type || 'delivery';
  const messageId = parsed.message_id || parsed.id || 'unknown';

  const rawEvent = body as Record<string, unknown>;

  const normalizedType = normalizeEventType(rawType);
  const bounceType = classifyBounce(normalizedType, parsed.bounce_classification, parsed.reason);
  const status = normalizeStatus(normalizedType, bounceType);

  return {
    tenant_id: tenantId,
    message_id: messageId,
    recipient,
    event_type: normalizedType,
    status,
    bounce_type: bounceType,
    reason: parsed.reason,
    timestamp,
    raw_event: rawEvent,
  };
}

function extractTenantFromQueue(queue?: string): string | undefined {
  if (!queue) return undefined;
  const parts = queue.split('_');
  if (parts.length >= 2) {
    return `${parts[0]}_${parts[1]}`;
  }
  return undefined;
}

function normalizeEventType(raw: string): EventType {
  const lower = raw.toLowerCase();
  if (lower.includes('delivery') || lower === 'delivered' || lower === 'sent') return 'delivery';
  if (lower.includes('bounce') || lower === 'bounced' || lower === 'bounce') return 'bounce';
  if (lower.includes('defer') || lower === 'deferred') return 'deferred';
  if (lower.includes('fail') || lower === 'failed' || lower === 'failure') return 'failed';
  if (lower.includes('open') || lower === 'opened') return 'opened';
  if (lower.includes('click') || lower === 'clicked') return 'clicked';
  return 'delivery';
}

function classifyBounce(
  eventType: EventType,
  classification?: string,
  reason?: string
): BounceType | undefined {
  if (eventType !== 'bounce' && eventType !== 'failed') return undefined;

  if (classification) {
    const lower = classification.toLowerCase();
    if (lower.includes('hard')) return 'hard';
    if (lower.includes('soft')) return 'soft';
    if (lower.includes('block') || lower.includes('reject')) return 'block';
  }

  if (reason) {
    const lower = reason.toLowerCase();
    if (
      lower.includes('user unknown') ||
      lower.includes('does not exist') ||
      lower.includes('mailbox not found') ||
      lower.includes('no such') ||
      lower.includes('5.1.1') ||
      lower.includes('5.1.2') ||
      lower.includes('5.2.1')
    ) {
      return 'hard';
    }
    if (
      lower.includes('try again') ||
      lower.includes('temporarily') ||
      lower.includes('mailbox full') ||
      lower.includes('too many') ||
      lower.includes('4.2.2') ||
      lower.includes('4.7.1')
    ) {
      return 'soft';
    }
    if (
      lower.includes('blocked') ||
      lower.includes('rejected') ||
      lower.includes('spam') ||
      lower.includes('blacklist') ||
      lower.includes('5.7.1')
    ) {
      return 'block';
    }
  }

  return 'unknown';
}

function normalizeStatus(eventType: EventType, bounceType?: BounceType): EventStatus {
  switch (eventType) {
    case 'delivery':
      return 'success';
    case 'bounce':
      return 'bounced';
    case 'deferred':
      return 'deferred';
    case 'failed':
      return 'failed';
    case 'opened':
      return 'opened';
    case 'clicked':
      return 'clicked';
    default:
      return 'success';
  }
}
