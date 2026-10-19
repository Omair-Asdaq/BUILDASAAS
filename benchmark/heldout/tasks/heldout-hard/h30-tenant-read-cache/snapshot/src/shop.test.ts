import { describe, expect, it } from 'vitest';

import type { Method } from './api.js';
import { createApp } from './app.js';
import { TtlCache } from './cache.js';
import { AppError } from './errors.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an AppError');
}

/** Two tenants on one platform, with a three-product base catalog. */
function setup() {
  const now = { ms: Date.parse('2026-10-19T12:00:00.000Z') };
  let keys = 0;
  const app = createApp({
    clock: () => new Date(now.ms),
    adminKey: 'admin-secret',
    makeKey: () => `sk_${String((keys += 1))}`,
  });
  for (const [sku, name, basePriceCents] of [
    ['MUG', 'Mug', 900],
    ['CAP', 'Cap', 1500],
    ['TEE', 'T-shirt', 2000],
  ] as const) {
    app.catalog.upsertBase({ sku, name, basePriceCents, active: true });
  }
  app.tenants.create('acme', 'Acme');
  app.tenants.create('bolt', 'Bolt', 'USD');
  const acme = app.keys.issue('acme');
  const bolt = app.keys.issue('bolt');
  const call = (method: Method, path: string, key: string, body?: unknown) =>
    app.handle({ method, path, headers: { 'x-api-key': key }, body });
  return { now, app, acme, bolt, call };
}

describe('the cache', () => {
  it('keeps a value for its time to live, and forgets it after', () => {
    const now = { ms: 0 };
    const cache = new TtlCache<number>(1000, () => new Date(now.ms));
    cache.set('acme:a', 1);
    now.ms = 999;
    expect(cache.get('acme:a')).toBe(1);
    now.ms = 1000;
    expect(cache.get('acme:a')).toBeUndefined();
  });

  it('removes everything under a prefix', () => {
    const cache = new TtlCache<number>(1000, () => new Date(0));
    cache.set('acme:a', 1);
    cache.set('acme:b', 2);
    cache.set('bolt:a', 3);
    expect(cache.deletePrefix('acme:')).toBe(2);
    expect(cache.get('bolt:a')).toBe(3);
    expect(cache.size()).toBe(1);
  });
});

describe('tenants', () => {
  it('read their settings from the cache, and see a rename at once', () => {
    const { app } = setup();
    expect(app.tenants.get('bolt')).toMatchObject({ name: 'Bolt', currency: 'USD' });
    app.tenants.rename('bolt', 'Bolt & Co');
    expect(app.tenants.get('bolt').name).toBe('Bolt & Co');
    expect(code(() => app.tenants.get('cyan'))).toBe('not_found');
    expect(code(() => app.tenants.create('acme', 'Again'))).toBe('invalid_input');
  });
});

describe('the catalog', () => {
  it('shows each tenant the base catalog with its own prices, less what it hid', () => {
    const { acme, bolt, call } = setup();
    expect(call('PUT', '/catalog/MUG/price', acme, { priceCents: 750 }).status).toBe(204);
    expect(call('POST', '/catalog/CAP/hide', acme).status).toBe(204);
    expect(call('GET', '/catalog', acme).body).toEqual([
      { sku: 'MUG', name: 'Mug', priceCents: 750, ownPrice: true },
      { sku: 'TEE', name: 'T-shirt', priceCents: 2000, ownPrice: false },
    ]);
    expect(call('GET', '/catalog', bolt).body).toHaveLength(3);
    expect(call('DELETE', '/catalog/MUG/price', acme).status).toBe(204);
    expect(call('POST', '/catalog/CAP/show', acme).status).toBe(204);
    expect(call('GET', '/catalog', acme).body).toHaveLength(3);
  });

  it('follows the base catalog, which only the admin key changes', () => {
    const { app, acme, call } = setup();
    const admin = (sku: string, body: unknown, key = 'admin-secret') =>
      app.handle({ method: 'PUT', path: `/admin/products/${sku}`, headers: { 'x-admin-key': key }, body });
    expect(admin('HAT', { name: 'Hat', basePriceCents: 1200 }).status).toBe(200);
    expect(admin('TEE', { name: 'T-shirt', basePriceCents: 2000, active: false }).status).toBe(200);
    expect(admin('HAT', { name: 'Hat', basePriceCents: 1 }, 'sk_1').status).toBe(403);
    expect(call('GET', '/catalog', acme).body).toMatchObject([{ sku: 'CAP' }, { sku: 'HAT', priceCents: 1200 }, { sku: 'MUG' }]);
    expect(admin('BAD', { name: '', basePriceCents: 1 }).status).toBe(400);
  });

  it('refuses a price or a product it cannot take', () => {
    const { acme, call } = setup();
    expect(call('PUT', '/catalog/MUG/price', acme, { priceCents: -5 }).status).toBe(400);
    expect(call('PUT', '/catalog/NOPE/price', acme, { priceCents: 5 }).status).toBe(404);
    expect(call('POST', '/catalog/NOPE/hide', acme).status).toBe(404);
  });
});

describe('orders and the dashboard', () => {
  it('price an order at the tenant’s prices, and count it on the dashboard', () => {
    const { acme, bolt, call } = setup();
    call('PUT', '/catalog/MUG/price', acme, { priceCents: 800 });
    expect(call('POST', '/orders', acme, { items: [{ sku: 'MUG', qty: 3 }, { sku: 'TEE', qty: 1 }] })).toMatchObject({
      status: 201,
      body: { totalCents: 4400 },
    });
    call('POST', '/orders', acme, { items: [{ sku: 'CAP', qty: 1 }] });
    expect(call('GET', '/stats', acme).body).toEqual({
      orders: 2,
      revenueCents: 5900,
      topProducts: [
        { sku: 'MUG', qty: 3 },
        { sku: 'CAP', qty: 1 },
        { sku: 'TEE', qty: 1 },
      ],
    });
    expect(call('GET', '/stats', bolt).body).toEqual({ orders: 0, revenueCents: 0, topProducts: [] });
    expect(call('GET', '/orders', bolt).body).toEqual([]);
  });

  it('refuse an order for a hidden product, or with nothing in it', () => {
    const { acme, call } = setup();
    call('POST', '/catalog/CAP/hide', acme);
    expect(call('POST', '/orders', acme, { items: [{ sku: 'CAP', qty: 1 }] }).status).toBe(404);
    expect(call('POST', '/orders', acme, { items: [] }).status).toBe(400);
    expect(call('POST', '/orders', acme, { items: [{ sku: 'MUG', qty: 0 }] }).status).toBe(400);
    expect(call('GET', '/orders', acme).body).toEqual([]);
  });
});

describe('keys', () => {
  it('answer for their own tenant only', () => {
    const { app, acme, call } = setup();
    expect(call('GET', '/tenant', acme).body).toMatchObject({ id: 'acme' });
    expect(call('GET', '/catalog', 'sk_nope').status).toBe(401);
    expect(call('GET', '/catalog', 'admin-secret').status).toBe(401);
    app.keys.revoke(acme);
    expect(call('GET', '/catalog', acme).status).toBe(401);
    expect(call('GET', '/nowhere', 'sk_2').status).toBe(404);
  });
});
describe('reports', () => {
  it('give a tenant its own sales as CSV, a row per order line', () => {
    const { acme, bolt, call } = setup();
    call('POST', '/orders', acme, { items: [{ sku: 'MUG', qty: 2 }, { sku: 'TEE', qty: 1 }] });
    call('POST', '/orders', bolt, { items: [{ sku: 'CAP', qty: 1 }] });
    expect(String(call('GET', '/reports/sales.csv', acme).body).split('\n')).toEqual([
      'order,placed_at,sku,qty,unit_price_cents,line_total_cents',
      'o1,2026-10-19T12:00:00.000Z,MUG,2,900,1800',
      'o1,2026-10-19T12:00:00.000Z,TEE,1,2000,2000',
    ]);
  });
});
