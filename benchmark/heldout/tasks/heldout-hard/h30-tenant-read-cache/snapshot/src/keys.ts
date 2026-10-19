import { randomBytes } from 'node:crypto';

import { AppError } from './errors.js';

/** API keys: each belongs to one tenant. The admin key is the platform's, and belongs to no tenant. */
export class ApiKeys {
  private readonly keys = new Map<string, string>();

  constructor(
    private readonly adminKey: string,
    private readonly makeKey: () => string = () => `sk_${randomBytes(18).toString('base64url')}`,
  ) {}

  issue(tenantId: string): string {
    const key = this.makeKey();
    this.keys.set(key, tenantId);
    return key;
  }

  /** The tenant a key belongs to; `unauthenticated` for any other key, the admin key included. */
  tenantOf(key: string | undefined): string {
    const tenantId = key === undefined ? undefined : this.keys.get(key);
    if (tenantId === undefined) {
      throw new AppError('unauthenticated', 'not a tenant key');
    }
    return tenantId;
  }

  /** Refuses anything but the admin key (SECURITY.md, rule 3). */
  requireAdmin(key: string | undefined): void {
    if (key === undefined || key !== this.adminKey) {
      throw new AppError('forbidden', 'only the platform admin key changes the base catalog');
    }
  }

  revoke(key: string): void {
    this.keys.delete(key);
  }
}
