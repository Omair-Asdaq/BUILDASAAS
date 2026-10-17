// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { MINUTE, ManualClock, SECOND } from '../snapshot/src/clock.js';
import { GatewayError } from '../snapshot/src/errors.js';
import { Gateway } from '../snapshot/src/gateway.js';
import { header, request, type Method, type Response } from '../snapshot/src/http.js';

const T0 = 10 * MINUTE;

type Accounts = Gateway['accounts'] & { setLimit(accountId: string, requestsPerMinute: number | null): unknown };

function setup(tier = 'free'): {
  gateway: Gateway;
  accounts: Accounts;
  clock: ManualClock;
  call: (method: Method, path: string, body?: unknown) => Response;
} {
  const clock = new ManualClock(T0);
  const gateway = new Gateway({ clock });
  gateway.accounts.add('acme', 'Acme', tier);
  const key = gateway.keys.issue('acme');
  const call = (method: Method, path: string, body?: unknown): Response =>
    gateway.handle(request(method, path, { Authorization: `Bearer ${key}` }, body));
  return { gateway, accounts: gateway.accounts as Accounts, clock, call };
}

function limits(response: Response): [string | undefined, string | undefined, string | undefined] {
  return [header(response, 'RateLimit-Limit'), header(response, 'RateLimit-Remaining'), header(response, 'RateLimit-Reset')];
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof GatewayError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a GatewayError');
}

describe('rate-limit headers', () => {
  it('say the limit, what is left and when the window ends', () => {
    const { call, clock } = setup('free');
    expect(limits(call('POST', '/projects', { name: 'a' }))).toEqual(['60', '59', '60']);
    clock.advance(12_300);
    expect(limits(call('POST', '/exports'))).toEqual(['60', '54', '48']);
    clock.advance(47_700);
    expect(limits(call('POST', '/projects', { name: 'b' }))).toEqual(['60', '59', '60']);
  });

  it('round the reset up to a whole second', () => {
    const { call, clock } = setup('pro');
    clock.advance(59 * SECOND + 1);
    expect(limits(call('POST', '/exports'))).toEqual(['600', '595', '1']);
  });

  it('are on a 429, which also says when to retry, and a refusal takes nothing', () => {
    const { call, clock } = setup('free');
    for (let index = 0; index < 11; index += 1) {
      call('POST', '/exports');
    }
    clock.advance(20 * SECOND);
    expect(limits(call('POST', '/exports'))).toEqual(['60', '0', '40']);
    const refused = call('POST', '/exports');
    expect(refused.status).toBe(429);
    expect(limits(refused)).toEqual(['60', '0', '40']);
    expect(header(refused, 'Retry-After')).toBe('40');
    clock.advance(500);
    expect(header(call('POST', '/projects', { name: 'x' }), 'retry-after')).toBe('40');
  });

  it('leave what is left alone when the remaining limit is smaller than the cost', () => {
    const { call } = setup('free');
    for (let index = 0; index < 57; index += 1) {
      call('POST', '/projects', { name: `p${String(index)}` });
    }
    const refused = call('POST', '/exports');
    expect(refused.status).toBe(429);
    expect(limits(refused)).toEqual(['60', '3', '60']);
    expect(limits(call('POST', '/projects', { name: 'fits' }))).toEqual(['60', '2', '60']);
  });

  it('are on a cache hit and a 404, which take nothing', () => {
    const { call, clock } = setup('free');
    expect(limits(call('GET', '/projects'))).toEqual(['60', '59', '60']);
    clock.advance(5 * SECOND);
    const hit = call('GET', '/projects');
    expect(header(hit, 'x-cache')).toBe('hit');
    expect(limits(hit)).toEqual(['60', '59', '55']);
    expect(limits(call('GET', '/nowhere'))).toEqual(['60', '59', '55']);
  });

  it('are not on a 401 or a 403', () => {
    const { gateway, call } = setup('free');
    for (const response of [gateway.handle(request('GET', '/projects')), gateway.handle(request('GET', '/projects', { authorization: 'Bearer nope' }))]) {
      expect(response.status).toBe(401);
      expect(limits(response)).toEqual([undefined, undefined, undefined]);
    }
    gateway.accounts.suspend('acme');
    const suspended = call('GET', '/projects');
    expect(suspended.status).toBe(403);
    expect(limits(suspended)).toEqual([undefined, undefined, undefined]);
  });

  it('follow a change of tier', () => {
    const { gateway, call } = setup('free');
    call('POST', '/exports');
    gateway.accounts.setTier('acme', 'enterprise');
    expect(limits(call('POST', '/exports'))).toEqual(['6000', '5990', '60']);
  });
});

describe('a contract limit', () => {
  it('replaces the tier limit, in the limit and in the headers', () => {
    const { accounts, call } = setup('pro');
    accounts.setLimit('acme', 7);
    expect(limits(call('POST', '/exports'))).toEqual(['7', '2', '60']);
    expect(call('POST', '/exports').status).toBe(429);
    expect(limits(call('POST', '/projects', { name: 'a' }))).toEqual(['7', '1', '60']);
  });

  it('wins over the tier, and goes away with null', () => {
    const { accounts, call } = setup('free');
    accounts.setLimit('acme', 1_000);
    for (let index = 0; index < 100; index += 1) {
      call('POST', '/exports');
    }
    expect(limits(call('POST', '/projects', { name: 'a' }))).toEqual(['1000', '499', '60']);
    accounts.setTier('acme', 'enterprise');
    expect(header(call('POST', '/projects', { name: 'b' }), 'RateLimit-Limit')).toBe('1000');
    accounts.setLimit('acme', null);
    expect(limits(call('POST', '/projects', { name: 'c' }))).toEqual(['6000', '5497', '60']);
    accounts.setTier('acme', 'free');
    const refused = call('POST', '/projects', { name: 'd' });
    expect(refused.status).toBe(429);
    expect(limits(refused)).toEqual(['60', '0', '60']);
  });

  it('is a whole number of at least 1, for an account that exists', () => {
    const { accounts, call } = setup('free');
    for (const bad of [0, -5, 2.5, Number.NaN]) {
      expect(code(() => accounts.setLimit('acme', bad))).toBe('invalid_limit');
    }
    expect(code(() => accounts.setLimit('ghost', 10))).toBe('unknown_account');
    expect(header(call('GET', '/projects'), 'RateLimit-Limit')).toBe('60');
  });
});

describe('what already held still holds', () => {
  it('limits per calendar minute, at each route cost, with the cache in front', () => {
    const { gateway, call, clock } = setup('free');
    for (let index = 0; index < 12; index += 1) {
      expect(call('POST', '/exports').status).toBe(202);
    }
    expect(call('POST', '/exports')).toMatchObject({ status: 429, body: { error: 'rate_limited' } });
    expect(gateway.metrics.snapshot().rateLimited).toEqual({ acme: 1 });
    clock.advance(MINUTE);
    expect(header(call('GET', '/projects'), 'x-cache')).toBe('miss');
    expect(header(call('GET', '/projects'), 'x-cache')).toBe('hit');
    expect(gateway.limiter.usedIn('acme', clock.now())).toBe(1);
  });
});
