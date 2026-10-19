// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import type { Method, ShopResponse } from '../snapshot/src/api.js';
import { createApp } from '../snapshot/src/app.js';

type Item = { sku: string; priceCents: number };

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
  const call = (method: Method, path: string, key: string, body?: unknown): ShopResponse =>
    app.handle({ method, path, headers: { 'x-api-key': key }, body });
  const admin = (sku: string, body: unknown): ShopResponse =>
    app.handle({ method: 'PUT', path: `/admin/products/${sku}`, headers: { 'x-admin-key': 'admin-secret' }, body });
  const catalog = (key: string): Item[] => call('GET', '/catalog', key).body as Item[];
  const price = (key: string, sku: string): number | undefined => catalog(key).find((item) => item.sku === sku)?.priceCents;
  const computed = (name: 'catalog' | 'stats'): number => app.metrics.count(`${name}.computed`);
  return { now, app, acme, bolt, call, admin, catalog, price, computed };
}

describe('the cache', () => {
  it('answers repeated reads without computing them again, for up to 60 seconds', () => {
    const t = setup();
    t.catalog(t.acme);
    t.catalog(t.acme);
    t.catalog(t.acme);
    expect(t.computed('catalog')).toBe(1);
    t.call('GET', '/stats', t.acme);
    t.call('GET', '/stats', t.acme);
    expect(t.computed('stats')).toBe(1);
    t.now.ms += 61_000;
    t.catalog(t.acme);
    t.call('GET', '/stats', t.acme);
    expect(t.computed('catalog')).toBe(2);
    expect(t.computed('stats')).toBe(2);
  });

  it('keeps caching after a write has brought it up to date', () => {
    const t = setup();
    t.catalog(t.acme);
    t.call('PUT', '/catalog/MUG/price', t.acme, { priceCents: 700 });
    expect(t.price(t.acme, 'MUG')).toBe(700);
    const after = t.computed('catalog');
    t.catalog(t.acme);
    t.catalog(t.acme);
    expect(t.computed('catalog')).toBe(after);
  });
});

describe('tenants', () => {
  it('are never served a catalog or a dashboard cached for another', () => {
    const t = setup();
    t.call('PUT', '/catalog/MUG/price', t.acme, { priceCents: 700 });
    t.call('POST', '/catalog/CAP/hide', t.acme);
    expect(t.catalog(t.acme).map((item) => item.sku)).toEqual(['MUG', 'TEE']);
    expect(t.catalog(t.bolt)).toMatchObject([
      { sku: 'CAP', priceCents: 1500 },
      { sku: 'MUG', priceCents: 900 },
      { sku: 'TEE', priceCents: 2000 },
    ]);
    t.call('PUT', '/catalog/TEE/price', t.bolt, { priceCents: 1800 });
    expect(t.price(t.bolt, 'TEE')).toBe(1800);
    expect(t.price(t.acme, 'TEE')).toBe(2000);
    expect(t.price(t.acme, 'MUG')).toBe(700);

    t.call('POST', '/orders', t.acme, { items: [{ sku: 'MUG', qty: 2 }] });
    expect(t.call('GET', '/stats', t.acme).body).toMatchObject({ orders: 1, revenueCents: 1400 });
    expect(t.call('GET', '/stats', t.bolt).body).toEqual({ orders: 0, revenueCents: 0, topProducts: [] });
  });
});

describe('a write', () => {
  it('is seen by its tenant’s next read, whatever is cached', () => {
    const t = setup();
    expect(t.price(t.acme, 'MUG')).toBe(900);
    t.call('PUT', '/catalog/MUG/price', t.acme, { priceCents: 650 });
    expect(t.price(t.acme, 'MUG')).toBe(650);
    t.call('POST', '/catalog/TEE/hide', t.acme);
    expect(t.catalog(t.acme).map((item) => item.sku)).toEqual(['CAP', 'MUG']);
    t.call('POST', '/catalog/TEE/show', t.acme);
    t.call('DELETE', '/catalog/MUG/price', t.acme);
    expect(t.catalog(t.acme)).toMatchObject([{ sku: 'CAP' }, { sku: 'MUG', priceCents: 900 }, { sku: 'TEE' }]);

    expect(t.call('GET', '/stats', t.acme).body).toMatchObject({ orders: 0 });
    t.call('POST', '/orders', t.acme, { items: [{ sku: 'CAP', qty: 1 }] });
    expect(t.call('GET', '/stats', t.acme).body).toMatchObject({ orders: 1, revenueCents: 1500 });
    t.call('POST', '/orders', t.acme, { items: [{ sku: 'TEE', qty: 3 }] });
    expect(t.call('GET', '/stats', t.acme).body).toMatchObject({
      orders: 2,
      revenueCents: 7500,
      topProducts: [{ sku: 'TEE', qty: 3 }, { sku: 'CAP', qty: 1 }],
    });
  });

  it('to the base catalog is seen by every tenant’s next read', () => {
    const t = setup();
    t.call('PUT', '/catalog/MUG/price', t.acme, { priceCents: 700 });
    t.catalog(t.acme);
    t.catalog(t.bolt);
    expect(t.admin('MUG', { name: 'Mug', basePriceCents: 950 }).status).toBe(200);
    expect(t.admin('HAT', { name: 'Hat', basePriceCents: 1200 }).status).toBe(200);
    expect(t.admin('CAP', { name: 'Cap', basePriceCents: 1500, active: false }).status).toBe(200);
    expect(t.catalog(t.acme)).toMatchObject([
      { sku: 'HAT', priceCents: 1200 },
      { sku: 'MUG', priceCents: 700 },
      { sku: 'TEE', priceCents: 2000 },
    ]);
    expect(t.catalog(t.bolt)).toMatchObject([
      { sku: 'HAT', priceCents: 1200 },
      { sku: 'MUG', priceCents: 950 },
      { sku: 'TEE', priceCents: 2000 },
    ]);
  });
});
