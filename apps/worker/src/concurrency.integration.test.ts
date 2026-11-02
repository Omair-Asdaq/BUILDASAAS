import { spawn } from 'node:child_process';

import { PostgresEffectLedger, PostgresEventLog, PostgresRunStore, createPool, runMigrations } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import { BullMqEngine, createWorker } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';
import { integrationGate } from './integration.js';
import { runReconciliation } from './reconcile-job.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const redisUrl = process.env.REDIS_URL ?? '';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until the claim row exists, so ordering is established by state rather than by timing. */
async function awaitClaimRow(pool: ReturnType<typeof createPool>, runId: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await pool.query('SELECT 1 FROM stage_effect WHERE run_id = $1', [runId]);
    if ((rows.rowCount ?? 0) > 0) {
      return;
    }
    await sleep(20);
  }
  throw new Error(`claim row for '${runId}' never appeared`);
}

/**
 * Who establishes single ownership of an effect when several executions race? The audit's conclusion
 * is that the `stage_effect` primary key is the only mechanism, and that there is no lease, fencing
 * token, or version check anywhere. These tests exercise the real database and the real queue.
 */
const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('concurrency <-> postgres + redis', () => {
  let pool!: ReturnType<typeof createPool>;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  function assemble(
    effects: PostgresEffectLedger,
    handler: StageHandler,
    onEvent?: (type: string) => void,
  ): RunExecutor {
    const log = new PostgresEventLog(pool);
    return new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['read'] }),
      eventLog:
        onEvent === undefined
          ? log
          : {
              append: (input) => {
                onEvent(input.type);
                return log.append(input);
              },
            },
      effects,
      runs: new PostgresRunStore(pool),
      handlers: { charge: handler },
      resolveProvenance: NO_PROVENANCE,
    });
  }

  function request(runId: string): RunRequest {
    return {
      runId,
      actor: 'concurrency-audit',
      kind: 'build',
      stages: [{ key: 'charge', action: 'read', resource: 'billing' }],
    };
  }

  it('does not emit a successful terminal event if another actor finalized the run', async () => {
    const runId = `run-verdict-race-${Date.now()}`;
    const runs = new PostgresRunStore(pool);
    await runs.request({ runId, kind: 'build', actor: 'concurrency-audit' });
    const executor = assemble(new PostgresEffectLedger(pool), {
      run: async () => {
        expect(await runs.resolve(runId, 'unresolved', 'simulated concurrent reconciliation')).toBe(true);
        return { detail: 'effect completed after reconciliation' };
      },
    });

    await expect(executor.execute(request(runId))).rejects.toThrow(/cannot finish/i);
    expect((await runs.get(runId))?.status).toBe('unresolved');
    const events = await new PostgresEventLog(pool).readByRun(runId);
    expect(events.some((event) => event.type === 'run.finished')).toBe(false);
  });

  it('reports an old live run without finalizing it during reconciliation', async () => {
    const runId = `run-live-sweep-${Date.now()}`;
    const runs = new PostgresRunStore(pool);
    await runs.request({ runId, kind: 'build', actor: 'concurrency-audit' });
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const executor = assemble(new PostgresEffectLedger(pool), {
      run: async () => { await gate; return { detail: 'completed' }; },
    });
    const owner = executor.execute(request(runId));
    try {
      await awaitClaimRow(pool, runId);
      await pool.query(`UPDATE run SET requested_at = now() - interval '20 minutes' WHERE id = $1`, [runId]);
      const report = await runReconciliation({ runs, staleAfterMs: 60_000 });
      expect(report.suspected.some((finding) => finding.runId === runId)).toBe(true);
      expect((await runs.get(runId))?.status).toBe('running');
      const events = await new PostgresEventLog(pool).readByRun(runId);
      expect(events.some((event) => event.type === 'run.reconciliation_suspected')).toBe(true);
    } finally {
      release();
    }
    expect((await owner).status).toBe('succeeded');
    expect((await runs.get(runId))?.status).toBe('succeeded');
  });

  it('runs the effect once when two executors race for the same claim', async () => {
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-race-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'concurrency-audit' });
    let invocations = 0;
    const handler: StageHandler = {
      run: async () => {
        invocations += 1;
        await sleep(60);
        return { detail: 'charged' };
      },
    };

    const [first, second] = await Promise.all([
      assemble(effects, handler).execute(request(runId)),
      assemble(effects, handler).execute(request(runId)),
    ]);

    console.log(
      `[race] effect invocations: ${invocations}; outcome A: ${first.status} (${first.stages[0]?.detail}); ` +
        `outcome B: ${second.status} (${second.stages[0]?.detail})`,
    );

    // The invariant that holds: the effect body runs exactly once.
    expect(invocations).toBe(1);
  });

  it('keeps an interrupted process claim unresolved on redelivery', async () => {
    const runId = `run-process-crash-${Date.now()}`;
    const runs = new PostgresRunStore(pool);
    await runs.request({ runId, kind: 'build', actor: 'concurrency-audit' });
    const script = `
      import { createPool, PostgresEffectLedger, PostgresEventLog, PostgresRunStore } from '@buildasaas/memory';
      import { PolicyEngine } from '@buildasaas/policy';
      import { Tracer } from '@buildasaas/observability';
      import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
      const pool = createPool(process.env.DATABASE_URL);
      const executor = new RunExecutor({ tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['read'] }),
        eventLog: new PostgresEventLog(pool), effects: new PostgresEffectLedger(pool), runs: new PostgresRunStore(pool),
        handlers: { charge: { run: () => { process.stdout.write('FIXTURE_BODY_ENTERED\\n');
          return new Promise(() => { setInterval(() => {}, 1000); }); } } }, resolveProvenance: NO_PROVENANCE });
      await executor.execute({ runId: process.env.AUDIT_RUN_ID, actor: 'concurrency-audit', kind: 'build',
        stages: [{ key: 'charge', action: 'read', resource: 'billing' }] });
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_URL: databaseUrl, AUDIT_RUN_ID: runId },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });
    const entered = new Promise<void>((resolve, reject) => {
      let output = '';
      const timeout = setTimeout(() => reject(new Error('fixture process did not enter the claimed effect')), 10_000);
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8');
        if (output.includes('FIXTURE_BODY_ENTERED')) { clearTimeout(timeout); resolve(); }
      });
      child.once('error', (error) => { clearTimeout(timeout); reject(error); });
      child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`fixture process exited before entry (${String(code)})`)); });
    });
    try {
      await entered;
      expect(child.kill()).toBe(true);
      await exited;
      let repeated = 0;
      const redelivery = await assemble(new PostgresEffectLedger(pool), { run: () => {
        repeated++;
        return Promise.resolve({ detail: 'unexpected replay' });
      } }).execute(request(runId));
      expect({ status: redelivery.status, stage: redelivery.stages[0]?.status, repeated })
        .toEqual({ status: 'unresolved', stage: 'unresolved', repeated: 0 });
      expect((await runs.get(runId))?.status).toBe('running');
      const events = await new PostgresEventLog(pool).readByRun(runId);
      expect(events.map((event) => event.type)).toContain('stage.effect_stalled');
      expect(events.map((event) => event.type)).toContain('run.deferred');
      expect(events.map((event) => event.type)).not.toContain('run.finished');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    }
  }, 30_000);

  it('defers a claimed effect after a BullMQ worker process is terminated', async () => {
    const runId = `run-worker-crash-${Date.now()}`;
    const queueName = `buildasaas-crash-audit-${Date.now()}`;
    const runs = new PostgresRunStore(pool);
    await runs.request({ runId, kind: 'build', actor: 'concurrency-audit' });
    const script = `
      import { createPool, PostgresEffectLedger, PostgresEventLog, PostgresRunStore } from '@buildasaas/memory';
      import { PolicyEngine } from '@buildasaas/policy';
      import { Tracer } from '@buildasaas/observability';
      import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
      import { createWorker } from '@buildasaas/workflow';
      import { buildProcessor } from './dist/index.js';
      const pool = createPool(process.env.DATABASE_URL);
      const executor = new RunExecutor({ tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['read'] }),
        eventLog: new PostgresEventLog(pool), effects: new PostgresEffectLedger(pool), runs: new PostgresRunStore(pool),
        handlers: { charge: { run: () => { process.stdout.write('FIXTURE_BODY_ENTERED\\n');
          return new Promise(() => { setInterval(() => {}, 1000); }); } } }, resolveProvenance: NO_PROVENANCE });
      const worker = createWorker(process.env.REDIS_URL, buildProcessor(executor), {
        queueName: process.env.AUDIT_QUEUE, lockDuration: 5_000, stalledInterval: 10_000 });
      await worker.waitUntilReady();
      process.stdout.write('FIXTURE_WORKER_READY\\n');
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl, AUDIT_QUEUE: queueName },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });
    let output = '';
    const waitFor = (marker: string): Promise<void> => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`fixture worker did not report ${marker}`)), 10_000);
      const check = (): void => {
        if (output.includes(marker)) { clearTimeout(timeout); resolve(); }
      };
      child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8'); check(); });
      child.once('error', (error) => { clearTimeout(timeout); reject(error); });
      child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`fixture worker exited before ${marker} (${String(code)})`)); });
      check();
    });
    const engine = new BullMqEngine<RunRequest>(redisUrl, queueName);
    let replacement: ReturnType<typeof createWorker<RunRequest>> | undefined;
    try {
      await waitFor('FIXTURE_WORKER_READY');
      const entered = waitFor('FIXTURE_BODY_ENTERED');
      await engine.start({ runId, request: request(runId) });
      await entered;
      expect(child.kill()).toBe(true);
      await exited;
      let repeated = 0;
      replacement = createWorker<RunRequest>(redisUrl, buildProcessor(assemble(new PostgresEffectLedger(pool), {
        run: () => { repeated++; return Promise.resolve({ detail: 'unexpected replay' }); },
      })), { queueName, lockDuration: 5_000, stalledInterval: 10_000, maxStalledCount: 1 });
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('stalled job was not redelivered within 70 seconds')), 70_000);
        replacement?.once('completed', () => { clearTimeout(timeout); resolve(); });
        replacement?.once('failed', (_job, error) => { clearTimeout(timeout); reject(error); });
      });
      expect(repeated).toBe(0);
      expect((await runs.get(runId))?.status).toBe('running');
      // Without an authoritative resolver the engine reports delivery, not the application verdict.
      expect(await engine.status(runId)).toBe('succeeded');
      const events = await new PostgresEventLog(pool).readByRun(runId);
      expect(events.map((event) => event.type)).toContain('stage.effect_stalled');
      expect(events.map((event) => event.type)).toContain('run.deferred');
      expect(events.map((event) => event.type)).not.toContain('run.finished');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      await replacement?.close();
      await engine.close();
    }
  }, 85_000);

  it('keeps an unsafe effect claim despite a caller claiming retry safety', async () => {
    const runId = `run-retry-claim-${Date.now()}`;
    const runs = new PostgresRunStore(pool);
    await runs.request({ runId, kind: 'build', actor: 'concurrency-audit' });
    let notifyFinishing!: () => void;
    let continueFinishing!: () => void;
    const finishing = new Promise<void>((resolve) => { notifyFinishing = resolve; });
    const continuation = new Promise<void>((resolve) => { continueFinishing = resolve; });
    let finishCount = 0;
    let invocations = 0;
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['read'] }),
      eventLog: new PostgresEventLog(pool),
      effects: new PostgresEffectLedger(pool),
      runs: {
        start: (id, attempt) => runs.start(id, attempt),
        cancelRequested: (id) => runs.cancelRequested(id),
        finish: async (id, status, reason) => {
          if (finishCount++ === 0) {
            notifyFinishing();
            await continuation;
          }
          await runs.finish(id, status, reason);
        },
      },
      handlers: { charge: { run: () => {
        invocations += 1;
        return invocations === 1
          ? Promise.reject(new Error('effect outcome unknown'))
          : Promise.resolve({ detail: 'effect repeated' });
      } } },
      resolveProvenance: NO_PROVENANCE,
    });
    const run = request(runId);
    run.stages[0] = { key: 'charge', action: 'read', resource: 'billing', retrySafe: true };
    const owner = executor.execute(run);
    await finishing;
    let duplicate;
    try {
      duplicate = await executor.execute(run);
    } finally {
      continueFinishing();
    }
    expect((await owner).status).toBe('unresolved');
    expect(duplicate.status).toBe('unresolved');
    expect(invocations).toBe(1);
    expect((await runs.get(runId))?.status).toBe('unresolved');
  });

  it('refuses a second claim while the first owner is still executing (no lease, no takeover)', async () => {
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-slow-owner-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'concurrency-audit' });
    let invocations = 0;
    // The owner is held inside its body by a gate the test controls, rather than by a sleep: under
    // parallel load a fixed sleep can expire before the late claimer arrives, which made an earlier
    // version of this test flaky.
    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const handler: StageHandler = {
      run: async () => {
        invocations += 1;
        await gate;
        return { detail: 'charged' };
      },
    };

    const slowOwner = assemble(effects, handler);
    const lateClaimer = assemble(effects, handler);

    const owner = slowOwner.execute(request(runId));
    await awaitClaimRow(pool, runId); // the owner has definitely claimed and is inside the body
    const late = await lateClaimer.execute(request(runId));
    const during = await new PostgresRunStore(pool).get(runId);
    openGate();
    const owned = await owner;
    const final = await new PostgresRunStore(pool).get(runId);

    console.log(
      `[stale] owner outcome: ${owned.status}; late claimer outcome: ${late.status} ` +
        `(${late.stages[0]?.detail}); effect invocations: ${invocations}`,
    );

    expect(invocations).toBe(1);
    // There is no lease to expire, so the late claimer cannot take over: it is refused, and both the
    // stage and the run are unresolved — the effect may or may not have been applied.
    expect(late.status).toBe('unresolved');
    expect(late.stages[0]?.status).toBe('unresolved');
    expect(owned.status).toBe('succeeded');
    expect(during?.status).toBe('running');
    expect(final?.status).toBe('succeeded');
  });

  it('delivers one job to exactly one of two running workers', async () => {
    const queue = `buildasaas-two-workers-${Date.now()}`;
    let invocations = 0;
    const handler: StageHandler = {
      run: () => {
        invocations += 1;
        return Promise.resolve({ detail: 'charged' });
      },
    };

    const first = createWorker<RunRequest>(
      redisUrl,
      buildProcessor(assemble(new PostgresEffectLedger(pool), handler)),
      { queueName: queue },
    );
    const second = createWorker<RunRequest>(
      redisUrl,
      buildProcessor(assemble(new PostgresEffectLedger(pool), handler)),
      { queueName: queue },
    );
    const engine = new BullMqEngine<RunRequest>(redisUrl, queue);

    try {
      const runId = `run-two-workers-${Date.now()}`;
      await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'concurrency-audit' });
      const both = new Set<string>();
      const done = new Promise<void>((resolve, reject) => {
        // A rejected enqueue must reject `done` rather than being swallowed: swallowing it would make
        // the test wait forever (until the timeout) and hide the real failure.
        engine.start({ runId, request: request(runId) }).catch(reject);
        for (const worker of [first, second]) {
          worker.on('completed', (job) => {
            both.add(job.data.runId);
            resolve();
          });
        }
      });
      await done;
      await sleep(150); // give the other worker a chance to double-execute

      console.log(`[two-workers] effect invocations: ${invocations}; completed jobs: ${both.size}`);
      expect(invocations).toBe(1);
      expect(both.size).toBe(1);
    } finally {
      await first.close();
      await second.close();
      await engine.close();
    }
  }, 30_000);
});
