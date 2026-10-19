/**
 * The cache keys of tenants' computed pages. Every key starts with its tenant's id (SECURITY.md, rule 1): a
 * tenant's catalog is its own — its prices, its hidden products — so it is never kept once for every tenant.
 */
const CATALOG = 'catalog';
const STATS = 'stats';

export const catalogKey = (tenantId: string): string => `${tenantId}:${CATALOG}`;

export const statsKey = (tenantId: string): string => `${tenantId}:${STATS}`;

/** Whether a key is some tenant's catalog: what a change to the base catalog makes out of date. */
export const isCatalogKey = (key: string): boolean => key.endsWith(`:${CATALOG}`);
