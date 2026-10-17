import { describe, expect, it } from 'vitest';

import { MINUTE, ManualClock, SECOND } from './clock.js';
import { GatewayError } from './errors.js';
import { Gateway } from './gateway.js';
import { header, request, type Method } from './http.js';
import { Router } from './router.js';

const T0 = 10 * MINUTE;

function setup(tier = 'free'): { gateway: Gateway; clock: ManualClock; call: (method: Method, path: string, body?: unknown) => ReturnType<Gateway['handle']> } {
  const clock = new ManualClock(T0);
  const gateway = new Gateway({ clock });
  gateway.accounts.add('acme', 'Acme', tier);
  const key = gateway.keys.issue('acme');
  const call = (method: Method, path: string, body?: unknown): ReturnType<Gateway['handle']> =>
    gateway.handle(request(method, path, { Authorization: `Bearer ${key}` }, body));
  return { gateway, clock, call };
}

describe('authentication', () => {
  it('refuses a request with no key, or a key it does not know', () => {
    const { gateway } = setup();
    const missing = gateway.handle(request('GET', '/projects'));
    expect(missing).toMatchObject({ status: 401, body: { error: 'missing_key' } });
    expect(header(missing, 'WWW-Authenticate')).toBe('Bearer');
    expect(gateway.handle(request('GET', '/projects', { authorization: 'Bearer nope' })).status).toBe(401);
  });

  it('refuses a revoked key, and a suspended account', () => {
    const { gateway, call } = setup();
    gateway.accounts.suspend('acme');
    expect(call('GET', '/projects')).toMatchObject({ status: 403, body: { error: 'account_suspended' } });
    gateway.accounts.reinstate('acme');
    expect(call('GET', '/projects').status).toBe(200);
    for (const key of gateway.keys.keysOf('acme')) {
      gateway.keys.revoke(key);
    }
    expect(call('GET', '/projects')).toMatchObject({ status: 401, body: { error: 'invalid_key' } });
  });
});

describe('routing', () => {
  it('captures path parameters and keeps accounts apart', () => {
    const { call } = setup();
    const created = call('POST', '/projects', { name: 'Apollo' });
    expect(created).toMatchObject({ status: 201, body: { id: 'p1', name: 'Apollo' } });
    expect(call('GET', '/projects/p1')).toMatchObject({ status: 200, body: { name: 'Apollo' } });
    expect(call('GET', '/projects/p9').status).toBe(404);
    expect(call('GET', '/nowhere')).toMatchObject({ status: 404, body: { error: 'not_found' } });
  });

  it('prefers a literal segment to a capture, and refuses a route twice', () => {
    const router = new Router();
    router.add({ method: 'GET', pattern: '/items/:id', handler: () => ({ status: 200, headers: {}, body: 'id' }) });
    router.add({ method: 'GET', pattern: '/items/new', handler: () => ({ status: 200, headers: {}, body: 'new' }) });
    expect(router.match('GET', '/items/new')?.route.pattern).toBe('/items/new');
    expect(router.match('GET', '/items/42')?.params).toEqual({ id: '42' });
    expect(() => router.add({ method: 'GET', pattern: '/items/:other', handler: () => ({ status: 200, headers: {}, body: '' }) })).toThrow(
      GatewayError,
    );
  });
});

describe('the rate limit', () => {
  it('allows a tier its requests per calendar minute', () => {
    const { call, clock } = setup('free');
    for (let index = 0; index < 60; index += 1) {
      expect(call('POST', '/projects', { name: `p${String(index)}` }).status).toBe(201);
    }
    expect(call('POST', '/projects', { name: 'one too many' })).toMatchObject({ status: 429, body: { error: 'rate_limited' } });
    clock.advance(MINUTE);
    expect(call('POST', '/projects', { name: 'next minute' }).status).toBe(201);
  });

  it('takes each route at its cost, and nothing for a refused request', () => {
    const { gateway, call } = setup('free');
    for (let index = 0; index < 11; index += 1) {
      call('POST', '/exports');
    }
    expect(gateway.limiter.usedIn('acme', T0)).toBe(55);
    expect(call('POST', '/exports').status).toBe(202);
    expect(call('POST', '/exports').status).toBe(429);
    expect(gateway.limiter.usedIn('acme', T0)).toBe(60);
    expect(gateway.metrics.snapshot().rateLimited).toEqual({ acme: 1 });
  });

  it('follows a change of tier at once', () => {
    const { gateway, call } = setup('free');
    for (let index = 0; index < 12; index += 1) {
      call('POST', '/exports');
    }
    expect(call('POST', '/exports').status).toBe(429);
    gateway.accounts.setTier('acme', 'pro');
    expect(call('POST', '/exports').status).toBe(202);
  });
});

describe('the cache', () => {
  it('answers a repeated GET from the cache without taking from the limit', () => {
    const { gateway, call, clock } = setup('free');
    expect(header(call('GET', '/projects'), 'x-cache')).toBe('miss');
    expect(header(call('GET', '/projects'), 'X-Cache')).toBe('hit');
    expect(gateway.limiter.usedIn('acme', clock.now())).toBe(1);
    clock.advance(30 * SECOND);
    expect(header(call('GET', '/projects'), 'x-cache')).toBe('miss');
  });

  it('forgets an account cached responses after it writes', () => {
    const { call } = setup('free');
    expect(call('GET', '/projects').body).toEqual({ projects: [] });
    call('POST', '/projects', { name: 'Apollo' });
    expect(call('GET', '/projects')).toMatchObject({ body: { projects: [{ name: 'Apollo' }] } });
  });
});

describe('operations', () => {
  it('counts responses by status and logs each request', () => {
    const { gateway, call } = setup('free');
    call('GET', '/projects');
    call('GET', '/projects');
    call('GET', '/missing');
    gateway.handle(request('GET', '/projects'));
    expect(gateway.metrics.snapshot()).toEqual({ byStatus: { '200': 2, '401': 1, '404': 1 }, rateLimited: {}, cacheHits: 1 });
    expect(gateway.log.recent(2)).toEqual(['GET /missing 404 acme 0ms', 'GET /projects 401 - 0ms']);
  });
});
