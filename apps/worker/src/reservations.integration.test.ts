import { PostgresReservationStore, createPool, runMigrations } from '@buildasaas/memory';
import { ProviderCostCaps, routeKey } from '@buildasaas/model-gateway';
import type { RouteKey } from '@buildasaas/model-gateway';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';
import { recoverOpenHolds } from './reservations.js';

const gate = integrationGate(['DATABASE_URL']);
const databaseUrl = process.env.DATABASE_URL ?? '';

/**
 * One worker start against real Postgres. Unique per run, so a row another run left behind cannot be
 * mistaken for this one's, and so a re-run of this file does not inherit the previous run's rows.
 */
const RUN = `hold-restart-${Date.now()}`;

function path(name: string): { route: RouteKey; model: string } {
  const model = `fixture/${RUN}-${name}`;
  return { route: routeKey('openai', model), model };
}

/**
 * The recovery the worker performs at boot, against the real store (readiness gap 7 residual, FA-024,
 * migration `0025_model_reservation_hold`).
 *
 * The property under test is the one the gap names: **a restart must not hand back headroom that may
 * already have been spent.** A previous process opens a hold before each provider attempt; the ones it
 * settled or released are done, and the ones it left open (an unknown outcome) must reduce the next
 * process's per-route caps — a fresh `ProviderCostCaps` stands in for that next process.
 *
 * Gated like every other Postgres suite in this package: without the services this file reports
 * GATED OFF, which is not a pass, and `pnpm verify:db` fails if it does not run.
 */
describe.skipIf(!gate.enabled)('reservation hold recovery <-> postgres', () => {
  let pool: ReturnType<typeof createPool>;
  let store: PostgresReservationStore;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    store = new PostgresReservationStore(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("reduces a fresh process's headroom by the holds left open, and by nothing else", async () => {
    const openRoute = path('open');
    const settledRoute = path('settled');
    const releasedRoute = path('released');
    const bigRoute = path('big');

    // The previous process: one hold per attempt, before each provider call.
    const openHold = await store.open({
      route: openRoute.route,
      provider: 'openai',
      model: openRoute.model,
      estimatedTokens: 1000,
      estimatedUsd: 0.4,
      runId: RUN,
      stage: 'code',
    });
    const settledHold = await store.open({
      route: settledRoute.route,
      provider: 'openai',
      model: settledRoute.model,
      estimatedTokens: 1000,
      estimatedUsd: 0.4,
      runId: RUN,
    });
    const releasedHold = await store.open({
      route: releasedRoute.route,
      provider: 'openai',
      model: releasedRoute.model,
      estimatedTokens: 1000,
      estimatedUsd: 0.4,
      runId: RUN,
    });
    const bigHold = await store.open({
      route: bigRoute.route,
      provider: 'openai',
      model: bigRoute.model,
      estimatedTokens: 100_000,
      // Larger than the cap this route will be given: the attempt already happened.
      estimatedUsd: 5,
      runId: RUN,
    });
    // Two known outcomes: the provider reported usage, and the attempt never reached it.
    await store.settle(settledHold.id, { actualTokens: 700, actualUsd: 0.21 });
    await store.release(releasedHold.id);

    const openBefore = await store.listOpen();
    // This run's open holds are exactly the two that had no known outcome.
    const mineBefore = openBefore.filter((hold) => hold.runId === RUN);
    expect(mineBefore.map((hold) => hold.id).sort()).toEqual([openHold.id, bigHold.id].sort());

    // The restart: a new process with new caps knows nothing about the previous process's reservations.
    const caps = new ProviderCostCaps({
      [openRoute.route]: 1,
      [settledRoute.route]: 1,
      [releasedRoute.route]: 1,
      [bigRoute.route]: 1,
    });
    expect(caps.remainingUsd(openRoute.route)).toBe(1);

    const recovered = await recoverOpenHolds(store, caps);

    // Every row was read, but only reservations for configured routes are reapplied.
    const cappedRoutes = new Set([openRoute.route, settledRoute.route, releasedRoute.route, bigRoute.route]);
    const expectedUsd = openBefore.reduce((total, hold) =>
      total + (cappedRoutes.has(hold.route) ? hold.estimatedUsd ?? 0 : 0), 0);
    expect(recovered.holds).toBe(openBefore.length);
    expect(recovered.recoveredUsd).toBeCloseTo(expectedUsd, 6);

    // The hold with no known outcome still holds its money.
    expect(caps.remainingUsd(openRoute.route)).toBeCloseTo(0.6, 6);
    // A settled hold is not re-applied: it became spend in the process that settled it.
    expect(caps.remainingUsd(settledRoute.route)).toBe(1);
    // Neither is a released one: that attempt never reached the provider.
    expect(caps.remainingUsd(releasedRoute.route)).toBe(1);
    // A hold larger than the cap leaves zero headroom, not free headroom.
    expect(caps.remainingUsd(bigRoute.route)).toBe(0);
    // Nothing was recorded as spend: a hold is a reservation.
    expect(caps.spentUsd(openRoute.route)).toBe(0);
  });

  it('refuses a newly capped route with an unquantified open hold until it is resolved', async () => {
    const target = path('new-cap-unknown');
    const { id } = await store.open({
      route: target.route, provider: 'openai', model: target.model,
      estimatedTokens: 10, estimatedUsd: null, runId: RUN,
    });
    const caps = new ProviderCostCaps({ [target.route]: 1 });
    await expect(recoverOpenHolds(store, caps)).rejects.toThrow(/unknown.*capped route/);
    expect(caps.remainingUsd(target.route)).toBe(1);
    // A human-facing resolution requires evidence; this direct store call is an isolated fixture only.
    await store.settle(id, { actualTokens: 10, actualUsd: 0.1 });
    await expect(recoverOpenHolds(store, caps)).resolves.toMatchObject({ recovered: 0 });
    // Settled spend is not recovered by the existing process-local cap (FA-054).
    expect(caps.spentUsd(target.route)).toBe(0);
  });

  it('stops reserving once the open hold is settled, and the next restart sees the full cap', async () => {
    const settledLater = path('settled-later');
    const { id } = await store.open({
      route: settledLater.route,
      provider: 'openai',
      model: settledLater.model,
      estimatedTokens: 1000,
      estimatedUsd: 0.3,
      runId: RUN,
    });

    const firstBoot = new ProviderCostCaps({ [settledLater.route]: 1 });
    await recoverOpenHolds(store, firstBoot);
    expect(firstBoot.remainingUsd(settledLater.route)).toBeCloseTo(0.7, 6);

    // The attempt finally reported its usage, so the hold leaves `open`.
    expect(await store.settle(id, { actualTokens: 400, actualUsd: 0.09 })).toBe(true);

    const secondBoot = new ProviderCostCaps({ [settledLater.route]: 1 });
    await recoverOpenHolds(store, secondBoot);
    // The route is free again — the settlement is what returns the headroom, not the restart.
    expect(secondBoot.remainingUsd(settledLater.route)).toBe(1);
    // And the row still records what the provider reported; it was not deleted by any recovery.
    expect(await store.get(id)).toMatchObject({
      status: 'settled',
      actualTokens: 400,
      actualUsd: 0.09,
    });
  });

  it('is idempotent across repeated boots: the rows are read, never rewritten', async () => {
    const repeat = path('repeat');
    const { id } = await store.open({
      route: repeat.route,
      provider: 'openai',
      model: repeat.model,
      estimatedTokens: 10,
      estimatedUsd: 0.2,
      runId: RUN,
    });
    const before = await store.get(id);

    const first = new ProviderCostCaps({ [repeat.route]: 1 });
    const second = new ProviderCostCaps({ [repeat.route]: 1 });
    await recoverOpenHolds(store, first);
    await recoverOpenHolds(store, second);

    expect(first.remainingUsd(repeat.route)).toBeCloseTo(0.8, 6);
    expect(second.remainingUsd(repeat.route)).toBeCloseTo(0.8, 6);
    // Recovery is a read plus a reservation: the stored row is untouched.
    expect(await store.get(id)).toEqual(before);
  });
});
