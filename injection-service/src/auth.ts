import type { Tenant } from './types';
import type { Request, Response, NextFunction } from 'express';

const TENANTS: Map<string, Tenant> = new Map([
  ['key-tenant1-abc123', {
    tenant_id: 'tenant_1',
    api_key: 'key-tenant1-abc123',
    domain: 'example1.com',
    sending_domains: ['example1.com'],
  }],
  ['key-tenant2-def456', {
    tenant_id: 'tenant_2',
    api_key: 'key-tenant2-def456',
    domain: 'example2.com',
    sending_domains: ['example2.com'],
  }],
]);

export interface AuthenticatedRequest extends Request {
  tenant?: Tenant;
}

export function authenticate(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const apiKey = req.headers['x-api-key'] as string || req.body?.api_key;

  if (!apiKey) {
    res.status(401).json({
      success: false,
      error: 'Missing API key',
      code: 'UNAUTHORIZED',
    });
    return;
  }

  const tenant = TENANTS.get(apiKey);
  if (!tenant) {
    res.status(403).json({
      success: false,
      error: 'Invalid API key',
      code: 'FORBIDDEN',
    });
    return;
  }

  const bodyTenantId = req.body?.tenant_id;
  if (bodyTenantId && bodyTenantId !== tenant.tenant_id) {
    res.status(403).json({
      success: false,
      error: 'Tenant ID mismatch with API key',
      code: 'TENANT_MISMATCH',
    });
    return;
  }

  req.tenant = tenant;
  next();
}

export function getTenantByApiKey(apiKey: string): Tenant | undefined {
  return TENANTS.get(apiKey);
}
