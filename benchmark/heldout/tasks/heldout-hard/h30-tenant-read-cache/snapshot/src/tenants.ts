import type { TtlCache } from './cache.js';
import { AppError } from './errors.js';

export const CURRENCIES = ['EUR', 'USD', 'GBP'] as const;

export type Currency = (typeof CURRENCIES)[number];

export interface Tenant {
  id: string;
  name: string;
  currency: Currency;
  createdAt: string;
}

const TENANT_ID = /^[a-z][a-z0-9-]{1,31}$/;

const settingsKey = (tenantId: string): string => `${tenantId}:tenant`;

/** The platform's tenants. A tenant's settings are read on every request, so they are cached under its id. */
export class TenantDirectory {
  private readonly tenants = new Map<string, Tenant>();

  constructor(
    private readonly cache: TtlCache<Tenant>,
    private readonly clock: () => Date,
  ) {}

  create(id: string, name: string, currency: Currency = 'EUR'): Tenant {
    if (!TENANT_ID.test(id)) {
      throw new AppError('invalid_input', `not a tenant id: ${id}`);
    }
    if (name.trim() === '' || !(CURRENCIES as readonly string[]).includes(currency)) {
      throw new AppError('invalid_input', 'a tenant has a name and one of the currencies');
    }
    if (this.tenants.has(id)) {
      throw new AppError('invalid_input', `tenant ${id} already exists`);
    }
    const tenant: Tenant = { id, name: name.trim(), currency, createdAt: this.clock().toISOString() };
    this.tenants.set(id, tenant);
    return { ...tenant };
  }

  get(id: string): Tenant {
    const cached = this.cache.get(settingsKey(id));
    if (cached !== undefined) {
      return { ...cached };
    }
    const tenant = this.tenants.get(id);
    if (tenant === undefined) {
      throw new AppError('not_found', `no tenant ${id}`);
    }
    this.cache.set(settingsKey(id), { ...tenant });
    return { ...tenant };
  }

  /** Renames a tenant; its cached settings go with the write (README, rule 2). */
  rename(id: string, name: string): Tenant {
    const tenant = this.tenants.get(id);
    if (tenant === undefined) {
      throw new AppError('not_found', `no tenant ${id}`);
    }
    if (name.trim() === '') {
      throw new AppError('invalid_input', 'a tenant has a name');
    }
    tenant.name = name.trim();
    this.cache.delete(settingsKey(id));
    return { ...tenant };
  }
}
