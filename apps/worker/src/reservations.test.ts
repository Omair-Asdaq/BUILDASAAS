import { ProviderCostCaps, routeKey } from '@buildasaas/model-gateway';
import type { ReservationHold, ReservationStore } from '@buildasaas/model-gateway';
import { describe, expect, it } from 'vitest';

import { recoverOpenHolds } from './reservations.js';

const ROUTE = routeKey('openai', 'fixture/coder');
const OTHER_ROUTE = routeKey('anthropic', 'fixture/reviewer');

/** A store whose only job here is to answer `listOpen`. */
function storeWith(holds: readonly ReservationHold[]): {
  store: ReservationStore;
  reads: () => number;
} {
  let reads = 0;
  return {
    reads: () => reads,
    store: {
      open: () => Promise.reject(new Error('recovery never opens a hold')),
      settle: () => Promise.reject(new Error('recovery never settles a hold')),
      release: () => Promise.reject(new Error('recovery never releases a hold')),
      listOpen: () => {
        reads += 1;
        return Promise.resolve([...holds]);
      },
    },
  };
}

function hold(overrides: Partial<ReservationHold> & { id: string }): ReservationHold {
  return {
    route: ROUTE,
    provider: 'openai',
    model: 'fixture/coder',
    estimatedTokens: 100,
    estimatedUsd: 0.25,
    runId: null,
    stage: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('recoverOpenHolds: a restart re-applies what the last process left reserved', () => {
  it('reduces the route headroom by every open hold and reports what it did', async () => {
    const { store } = storeWith([
      hold({ id: 'a', estimatedUsd: 0.25 }),
      hold({ id: 'b', estimatedUsd: 0.15 }),
    ]);
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });

    expect(caps.remainingUsd(ROUTE)).toBe(1);
    const recovered = await recoverOpenHolds(store, caps);

    expect(recovered).toEqual({ holds: 2, recovered: 2, skipped: 0, recoveredUsd: 0.4 });
    expect(caps.remainingUsd(ROUTE)).toBeCloseTo(0.6, 6);
    // Nothing was charged: a hold is a reservation.
    expect(caps.spentUsd(ROUTE)).toBe(0);
  });

  it('skips a hold on an uncapped route, and recovers the capped route', async () => {
    const { store } = storeWith([
      hold({ id: 'no-cap', estimatedUsd: null }),
      hold({ id: 'other', route: OTHER_ROUTE, provider: 'anthropic', estimatedUsd: 0.5 }),
    ]);
    const caps = new ProviderCostCaps({ [OTHER_ROUTE]: 2 });

    const recovered = await recoverOpenHolds(store, caps);

    expect(recovered).toEqual({ holds: 2, recovered: 1, skipped: 1, recoveredUsd: 0.5 });
    expect(caps.remainingUsd(ROUTE)).toBeNull();
    expect(caps.remainingUsd(OTHER_ROUTE)).toBeCloseTo(1.5, 6);
  });

  it('refuses to boot with an unquantified open hold on a newly capped route', async () => {
    const { store } = storeWith([
      hold({ id: 'known', estimatedUsd: 0.2 }),
      hold({ id: 'unknown', estimatedUsd: null }),
    ]);
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });
    await expect(recoverOpenHolds(store, caps)).rejects.toThrow(/unknown.*unknown.*cap/i);
    expect(caps.remainingUsd(ROUTE)).toBe(1); // recovery fails before applying partial state
  });

  it('does not report an uncapped route as a recovered dollar reservation', async () => {
    const { store } = storeWith([hold({ id: 'other', estimatedUsd: 0.25 })]);
    const caps = new ProviderCostCaps({ [OTHER_ROUTE]: 2 });
    await expect(recoverOpenHolds(store, caps)).resolves.toEqual({
      holds: 1, recovered: 0, skipped: 1, recoveredUsd: 0,
    });
  });

  it('leaves zero headroom rather than free headroom when a hold is larger than the cap', async () => {
    const { store } = storeWith([hold({ id: 'big', estimatedUsd: 5 })]);
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });

    await recoverOpenHolds(store, caps);
    expect(caps.remainingUsd(ROUTE)).toBe(0);
  });

  it('reads the holds but applies nothing when no cost cap is configured', async () => {
    const { store, reads } = storeWith([hold({ id: 'a' }), hold({ id: 'b' })]);

    const recovered = await recoverOpenHolds(store, undefined);

    expect(recovered).toEqual({ holds: 2, recovered: 0, skipped: 2, recoveredUsd: 0 });
    expect(reads()).toBe(1);
  });

  it('reads the store exactly once', async () => {
    const { store, reads } = storeWith([]);
    await recoverOpenHolds(store, new ProviderCostCaps({ [ROUTE]: 1 }));
    expect(reads()).toBe(1);
  });

  it('propagates a store that cannot be read, so the boot fails instead of guessing', async () => {
    const store: ReservationStore = {
      open: () => Promise.reject(new Error('unused')),
      settle: () => Promise.reject(new Error('unused')),
      release: () => Promise.reject(new Error('unused')),
      listOpen: () =>
        Promise.reject(new Error('connect postgres://audit:secret@127.0.0.1 refused')),
    };

    await expect(recoverOpenHolds(store, new ProviderCostCaps({ [ROUTE]: 1 }))).rejects.toThrow(
      /could not|refused/,
    );
  });
});
