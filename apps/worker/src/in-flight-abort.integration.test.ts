import { randomUUID } from 'node:crypto';

import {
  DefaultModelGateway,
  InMemoryCostLedger,
} from '@buildasaas/model-gateway';
import type { ProviderAdapter } from '@buildasaas/model-gateway';
import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { CANCEL_POLL_INTERVAL_MS, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import type { SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const TAG = `cancel-inflight-${Date.now()}-${randomUUID().slice(0, 8)}`;

/**
 * The in-flight half of the cancellation path, against real PostgreSQL: the intent is written through
 * `PostgresRunStore.requestCancel` (the same write `POST /api/runs/:id/cancel` makes), the executor's
 * poll reads that row while a stage body runs, and the abort reaches a **model call** and a **sandbox
 * run** through the ports this system really uses.
 *
 * The provider and the command are fakes: no model was called and no container started. What is proved
 * is that an operator's stop reaches a call in flight (within a bounded time), that no further attempt
 * or stage happens, that the stage stays `unresolved`, that the run is not recorded `canceled` on that
 * evidence, and that no `stage_effect` row is released, completed, deleted or re-owned by it.
 */
const gate = integrationGate(['DATABASE_URL']);

describe.skipIf(!gate.enabled)('in-flight cancellation <-> postgres', () => {
  let pool!: ReturnType<typeof createPool>;
  let runs!: PostgresRunStore;
  let effects!: PostgresEffectLedger;
  let events!: PostgresEventLog;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runs = new PostgresRunStore(pool);
    effects = new PostgresEffectLedger(pool);
    events = new PostgresEventLog(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  function stagedRequest(runId: string): RunRequest {
    return {
      runId,
      actor: 'operator',
      kind: 'build',
      stages: [
        { key: 'first', action: 'sandbox_exec', resource: 'repo:x' },
        { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
      ],
    };
  }

  function executorFor(handlers: Record<string, StageHandler>): RunExecutor {
    return new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: events,
      effects,
      runs,
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
  }

  it('aborts a model call in flight within the bound, and leaves the stage unresolved with its claim', async () => {
    const runId = `${TAG}-model`;
    const request = stagedRequest(runId);
    await runs.request({ runId, kind: 'build', actor: 'operator' });

    let providerCalls = 0;
    let abortedAt = 0;
    let providerInvokedAt = 0;
    // Resolves the moment the provider is invoked, so the test can commit the intent while the call is
    // unambiguously in flight rather than racing the store's own writes.
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    // A provider that never answers on its own: only the caller's abort settles the call.
    const adapter: ProviderAdapter = {
      id: 'local',
      complete: (input) => {
        providerCalls += 1;
        providerInvokedAt = Date.now();
        providerStarted();
        const signal = input.signal;
        return new Promise<never>((_resolve, reject) => {
          if (signal === undefined) {
            // No signal would mean the wiring is missing: the call would hang and this suite would fail
            // on its own timeout rather than passing.
            return;
          }
          const fail = (): void => {
            abortedAt = Date.now();
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
          };
          if (signal.aborted) {
            fail();
            return;
          }
          signal.addEventListener('abort', fail, { once: true });
        });
      },
      embed: () => Promise.reject(new Error('no embeddings in this fixture')),
    };
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { local: adapter },
      routes: { S: [{ provider: 'local', model: 'fake-model' }] },
      ledger,
    });

    let cancelAt = 0;
    let cancelIntent: Promise<string> = Promise.resolve('not-requested');
    let secondRan = false;
    const exec = executorFor({
      first: {
        run: async (context) => {
          // The built-in agent path forwards the stage's signal the same way; this is the model port.
          const call = gateway.complete({
            tier: 'S',
            prompt: 'never answered',
            ...(context.signal === undefined ? {} : { signal: context.signal }),
          });
          // A rejection is expected once the abort fires; it is handled below and must not be reported
          // as an unhandled rejection in between.
          call.catch(() => undefined);
          await started;
          // The operator's stop, committed through the store the API calls, while the call is in flight.
          cancelAt = Date.now();
          cancelIntent = runs
            .requestCancel(runId, { actor: 'operator:fixture', reason: 'stop the in-flight call' })
            .then((intent) => intent.outcome);
          await call;
          return { detail: 'the provider answered' };
        },
      },
      second: {
        run: () => {
          secondRan = true;
          return Promise.resolve({ detail: 'never' });
        },
      },
    });

    const result = await exec.execute(request);
    expect(await cancelIntent).toBe('requested');

    expect(providerInvokedAt).toBeGreaterThan(0);
    expect(abortedAt).toBeGreaterThanOrEqual(providerInvokedAt);
    // The bound: one poll interval, with headroom for a loaded machine — never the end of the call.
    expect(abortedAt - cancelAt).toBeLessThanOrEqual(CANCEL_POLL_INTERVAL_MS * 6);
    // One attempt: an aborted call is not retried and does not fall back.
    expect(providerCalls).toBe(1);
    expect(secondRan).toBe(false);

    // The honest verdict: unresolved, not canceled. The call was interrupted and whether it applied an
    // effect is unknown, so only a human closes this run.
    expect(result.status).toBe('unresolved');
    expect(result.stages.map((stage) => stage.status)).toEqual(['unresolved']);
    expect(result.stages[0]?.detail).toContain('aborted');

    const record = await runs.get(runId);
    expect(record?.status).toBe('unresolved');
    expect(record?.cancelRequestedAt).not.toBeNull();
    expect(record?.reason).toContain('cancellation was requested while stage');

    // The claim is retained: not released, not completed, not deleted, not re-owned.
    const claim = await pool.query<{ applied_at: Date | null; owner_token: string | null; stage_key: string }>(
      'SELECT applied_at, owner_token, stage_key FROM stage_effect WHERE run_id = $1 ORDER BY stage_key',
      [runId],
    );
    expect(claim.rows).toHaveLength(1);
    expect(claim.rows[0]?.stage_key).toBe('first');
    expect(claim.rows[0]?.applied_at).toBeNull();
    expect(claim.rows[0]?.owner_token).toMatch(/^[0-9a-f-]{36}$/);
    // It stays on the worklist, exactly as an uncancelled unknown effect would.
    expect((await runs.listStalledEffects(1000, runId)).some((effect) => effect.runId === runId)).toBe(true);
    // The second stage was never claimed: no row exists for it.
    const second = await pool.query('SELECT 1 FROM stage_effect WHERE run_id = $1 AND stage_key = $2', [
      runId,
      'second',
    ]);
    expect(second.rowCount).toBe(0);

    // One stage verdict and one run verdict; no `run.canceled` on an unknown effect.
    const timeline = await events.readByRun(runId, 1000);
    const types = timeline.map((event) => event.type);
    expect(types.filter((type) => type === 'stage.unresolved')).toHaveLength(1);
    expect(types.filter((type) => type === 'run.finished')).toHaveLength(1);
    expect(types).not.toContain('run.canceled');
    expect((await events.verify()).valid).toBe(true);
    // The provider reported no usage, so the spend is unknown — the reservation is not presented as a
    // refund and the ledger records the attempt as unknown rather than as zero.
    expect(ledger.unknownUsage).toHaveLength(1);
  }, 30_000);

  it('aborts a sandbox command in flight, starts no further command and keeps the claim', async () => {
    const runId = `${TAG}-sandbox`;
    const request = stagedRequest(runId);
    await runs.request({ runId, kind: 'build', actor: 'operator' });

    let commands = 0;
    let abortedAt = 0;
    let commandStartedAt = 0;
    // A command that sleeps until it is stopped: only the signal settles it, and it reports the stop the
    // way the Docker runner does — by rejecting, with the caller's own reason.
    const runner: SandboxRunner = {
      run: (input) => {
        commands += 1;
        commandStartedAt = Date.now();
        return new Promise((_resolve, reject) => {
          const signal = input.signal;
          if (signal === undefined) {
            return;
          }
          const fail = (): void => {
            abortedAt = Date.now();
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
          };
          if (signal.aborted) {
            fail();
            return;
          }
          signal.addEventListener('abort', fail, { once: true });
        });
      },
    };

    let cancelAt = 0;
    let cancelIntent: Promise<string> = Promise.resolve('not-requested');
    let secondRan = false;
    const exec = executorFor({
      first: {
        run: async (context) => {
          // The built-in sandbox handler forwards the stage's signal the same way.
          const command = runner.run({
            image: 'alpine:3',
            command: ['sleep', '600'],
            ...(context.signal === undefined ? {} : { signal: context.signal }),
          });
          // A rejection is expected once the abort fires; handled below, not left unhandled.
          command.catch(() => undefined);
          // The command is under way; commit the operator's stop while it is in flight.
          cancelAt = Date.now();
          cancelIntent = runs
            .requestCancel(runId, { actor: 'operator:fixture', reason: 'stop the command' })
            .then((intent) => intent.outcome);
          const result = await command;
          return { detail: `exited ${String(result.exitCode)}` };
        },
      },
      second: {
        run: () => {
          secondRan = true;
          return Promise.resolve({ detail: 'never' });
        },
      },
    });

    const result = await exec.execute(request);
    expect(await cancelIntent).toBe('requested');

    expect(commandStartedAt).toBeGreaterThan(0);
    expect(abortedAt - cancelAt).toBeLessThanOrEqual(CANCEL_POLL_INTERVAL_MS * 6);
    // No second command was started, and no further stage body ran.
    expect(commands).toBe(1);
    expect(secondRan).toBe(false);
    expect(result.status).toBe('unresolved');

    const claim = await pool.query<{ applied_at: Date | null; owner_token: string | null }>(
      'SELECT applied_at, owner_token FROM stage_effect WHERE run_id = $1 AND stage_key = $2',
      [runId, 'first'],
    );
    expect(claim.rows[0]).toMatchObject({ applied_at: null });
    expect(claim.rows[0]?.owner_token).not.toBeNull();
    expect((await events.verify()).valid).toBe(true);
  }, 30_000);
});
