export type EmailCategory = 'transactional' | 'promotional';

export interface SendRequest {
  tenant_id: string;
  api_key: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  text?: string;
  category: EmailCategory;
}

export interface SendResponse {
  success: boolean;
  message_id: string;
  tenant_id: string;
}

export interface ErrorResponse {
  success: false;
  error: string;
  code: string;
  details?: unknown;
}

export interface Tenant {
  tenant_id: string;
  api_key: string;
  domain: string;
  sending_domains: string[];
}
