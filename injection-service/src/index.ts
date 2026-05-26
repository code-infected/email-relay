import express from 'express';
import { z } from 'zod';
import { authenticate, AuthenticatedRequest } from './auth';
import { injectToKumoMTA } from './inject';
import type { SendResponse, ErrorResponse } from './types';
import axios from 'axios';
import { metrics } from './metrics';

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.use(express.json());

const sendRequestSchema = z.object({
  tenant_id: z.string().min(1, 'tenant_id is required'),
  api_key: z.string().min(1, 'api_key is required'),
  from: z.string().email('Invalid from email address'),
  to: z.string().email('Invalid to email address'),
  subject: z.string().min(1, 'subject is required'),
  html: z.string().min(1, 'html body is required'),
  text: z.string().optional(),
  category: z.enum(['transactional', 'promotional'], {
    errorMap: () => ({ message: 'category must be "transactional" or "promotional"' }),
  }),
});

app.post('/send', authenticate, async (req: AuthenticatedRequest, res) => {
  const startTime = Date.now();
  
  try {
    const validation = sendRequestSchema.safeParse(req.body);
    if (!validation.success) {
      const response: ErrorResponse = {
        success: false,
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        details: validation.error.flatten().fieldErrors,
      };
      res.status(400).json(response);
      return;
    }

    const payload = validation.data;
    const tenant = req.tenant!;

    if (!tenant.sending_domains.includes(payload.from.split('@')[1])) {
      const response: ErrorResponse = {
        success: false,
        error: `Domain not authorized for tenant ${tenant.tenant_id}`,
        code: 'UNAUTHORIZED_DOMAIN',
      };
      res.status(403).json(response);
      return;
    }

    // Check suppression list
    try {
      const suppressionCheck = await axios.get(
        `http://webhook-consumer:3001/suppression/check`,
        {
          params: {
            tenant_id: tenant.tenant_id,
            email: payload.to,
          },
          timeout: 1000,
        }
      );
      
      if (suppressionCheck.data.suppressed) {
        const response: ErrorResponse = {
          success: false,
          error: 'Recipient is suppressed due to previous bounce',
          code: 'RECIPIENT_SUPPRESSED',
        };
        res.status(400).json(response);
        return;
      }
    } catch (suppressionErr) {
      // If suppression check fails, log but allow send (fail open)
      console.warn('Suppression check failed:', suppressionErr);
    }

    const result = await injectToKumoMTA(payload, tenant);

    if (result.success) {
      metrics.increment('emails_sent_total', 1, {
        tenant_id: tenant.tenant_id,
        category: payload.category,
      });
      
      const latency = Date.now() - startTime;
      metrics.gauge('email_send_latency_ms', latency, {
        tenant_id: tenant.tenant_id,
      });
      
      const response: SendResponse = {
        success: true,
        message_id: result.message_id,
        tenant_id: tenant.tenant_id,
      };
      res.status(200).json(response);
    } else {
      metrics.increment('emails_failed_total', 1, {
        tenant_id: tenant.tenant_id,
        reason: 'injection_failed',
      });
      
      const response: ErrorResponse = {
        success: false,
        error: result.error || 'Injection failed',
        code: 'INJECTION_FAILED',
      };
      res.status(502).json(response);
    }
  } catch (err) {
    metrics.increment('emails_failed_total', 1, {
      tenant_id: req.tenant?.tenant_id || 'unknown',
      reason: 'internal_error',
    });
    
    const response: ErrorResponse = {
      success: false,
      error: err instanceof Error ? err.message : 'Internal server error',
      code: 'INTERNAL_ERROR',
    };
    res.status(500).json(response);
  }
});

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', service: 'injection-service' });
});

app.get('/metrics', (_req, res) => {
  res.set('Content-Type', 'text/plain');
  res.send(metrics.exportPrometheus());
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Injection service listening on port ${PORT}`);
});
