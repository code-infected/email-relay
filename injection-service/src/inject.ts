import nodemailer from 'nodemailer';
import { v4 as uuidv4 } from 'uuid';
import type { SendRequest, Tenant } from './types';

// Use port 25 for KumoMTA SMTP injection
const KUMOMTA_HOST = process.env.KUMOMTA_HOST || 'kumomta';
const KUMOMTA_PORT = parseInt(process.env.KUMOMTA_PORT || '25', 10);

const transporter = nodemailer.createTransport({
  host: KUMOMTA_HOST,
  port: KUMOMTA_PORT,
  secure: false,
  ignoreTLS: true,
});

export interface InjectionResult {
  success: boolean;
  message_id: string;
  error?: string;
}

export async function injectToKumoMTA(
  payload: SendRequest,
  tenant: Tenant
): Promise<InjectionResult> {
  const messageId = `<${uuidv4()}@${tenant.domain}>`;

  try {
    await transporter.sendMail({
      from: payload.from,
      to: payload.to,
      subject: payload.subject,
      text: payload.text || 'This email requires an HTML viewer.',
      html: payload.html,
      headers: {
        'X-Tenant-ID': tenant.tenant_id,
        'X-Category': payload.category,
        'Message-ID': messageId
      }
    });

    return {
      success: true,
      message_id: messageId,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    return {
      success: false,
      message_id: messageId,
      error: `KumoMTA injection failed: ${errorMessage}`,
    };
  }
}
