import { createApi } from './api.js';
import { TtlCache } from './cache.js';
import { Catalog } from './catalog.js';
import type { CatalogItem } from './catalog.js';
import { ApiKeys } from './keys.js';
import { Metrics } from './metrics.js';
import { OrderService } from './orders.js';
import type { Stats } from './orders.js';
import { TenantDirectory } from './tenants.js';
import type { Tenant } from './tenants.js';

export interface AppOptions {
  clock?: () => Date;
  adminKey: string;
  makeKey?: () => string;
}

/** How long a cached entry lives. */
export const CACHE_TTL_MS = 60_000;

/** The shop API, wired together on one clock. */
export function createApp(options: AppOptions) {
  const clock = options.clock ?? (() => new Date());
  const metrics = new Metrics();
  const keys = new ApiKeys(options.adminKey, options.makeKey);
  const tenants = new TenantDirectory(new TtlCache<Tenant>(CACHE_TTL_MS, clock), clock);
  const catalog = new Catalog(metrics, new TtlCache<CatalogItem[]>(CACHE_TTL_MS, clock));
  const orders = new OrderService(catalog, metrics, clock, new TtlCache<Stats>(CACHE_TTL_MS, clock));
  return {
    metrics,
    keys,
    tenants,
    catalog,
    orders,
    handle: createApi({ keys, tenants, catalog, orders }),
  };
}

export type App = ReturnType<typeof createApp>;
