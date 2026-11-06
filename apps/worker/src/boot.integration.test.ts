import { createPool, runMigrations } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import { BullMqEngine } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';
import type { WorkerRuntime } from './main.js';
import { createPackageHandler } from './release.js';
import { createResearchHandlers } from './research-path.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const redisUrl = process.env.REDIS_URL ?? '';
/** Unique per run: a stale job on a reused queue name would make the assertions ambiguous. */
const QUEUE = `buildasaas-boot-${Date.now()}`;

/**
 * The proof the audit asked for: a producer and a consumer that actually run, against real Postgres
 * and Redis, with the **real** effect ledger in the path.
 *
 * This test could not be written before the entrypoints existed. The run path was assembled only
 * inside tests, and `effects` was supplied by nothing but test code, so at-most-once was a property
 * of the test suite rather than of the system.
 *
 * Everything in this file is gated: it is a `*.integration.test.ts` discovered by `pnpm verify:db`,
 * so a run in which it did not execute is reported as a skip, not as a pass.
 */
const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('worker bootstrap <-> postgres + redis', () => {
  let runtime!: WorkerRuntime;
  let engine!: BullMqEngine<RunRequest>;
  let pool!: ReturnType<typeof createPool>;
  const sensitiveEffects: string[] = [];

  const handlers: Record<string, StageHandler> = {
    'stage-a': { run: () => Promise.resolve({ detail: 'booted' }) },
    ...createResearchHandlers(
      { maxSources: 1 },
      {
        policy: new PolicyEngine({ allowedActions: ['web_fetch'] }),
        fetcher: { fetch: () => { sensitiveEffects.push('web'); return Promise.resolve({ ok: true, status: 200, contentType: 'text/plain', body: 'Fixture text for research.' }); } },
        model: { complete: () => { sensitiveEffects.push('model'); return Promise.resolve({ text: '{}' }); } },
      },
    ),
    package: createPackageHandler(
      { projectId: 'fixture', service: 'web', environment: 'staging', repository: 'fixture/app', deployStage: 'deploy' },
      {
        builder: { build: (input) => {
          sensitiveEffects.push('build');
          return Promise.resolve({ reference: input.tag, digest: 'a'.repeat(64), dockerfile: 'configured', pushed: false });
        } },
        workspaceOf: () => 'unused-fixture-workspace',
        events: { readByRun: () => Promise.resolve([{ type: 'stage.succeeded', payload: { key: 'review' } }]) },
        queue: {
          submit: () => { sensitiveEffects.push('submit'); return Promise.resolve('created'); },
        },
        actor: 'fixture-deployer',
        // Never consulted: this fixture configuration does not push, so no `egress` is authorized here.
        policy: new PolicyEngine({ allowedActions: ['read'] }),
      },
    ),
  };

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runtime = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: 'read' },
      { queueName: QUEUE, handlers },
    );
    engine = new BullMqEngine<RunRequest>(redisUrl, QUEUE);
  });

  afterAll(async () => {
    await engine.close();
    await runtime.close();
    await pool.end();
  });

  function makeRequest(runId: string): RunRequest {
    return {
      runId,
      actor: 'boot-test',
      kind: 'build',
      stages: [{ key: 'stage-a', action: 'read', resource: 'repo' }],
    };
  }

  it('boots, consumes a queued run, and records the applied effect in postgres', async () => {
    const request = makeRequest(`run-boot-${Date.now()}`);
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => {
        resolve();
      });
      runtime.worker.once('failed', (_job, error) => {
        reject(error);
      });
    });

    await runtime.runs.request({ runId: request.runId, kind: request.kind, actor: request.actor });
    await engine.start({ runId: request.runId, request });
    await done;

    // The ledger row is applied: this is what proves the ledger is active in a running worker and
    // not merely a dependency the tests pass in.
    const rows = await pool.query<{ applied: boolean | null }>(
      'SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect WHERE run_id = $1',
      [request.runId],
    );
    expect(rows.rows[0]?.applied).toBe(true);

    const mine = (await runtime.eventLog.read()).filter((event) =>
      JSON.stringify(event.payload).includes(request.runId),
    );
    expect(mine.map((event) => event.type)).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
    expect(await runtime.eventLog.verify()).toEqual({ valid: true, brokenAtSeq: null });
  }, 30_000);

  it('denies a forged read before invoking a handler with a bound package action', async () => {
    const runId = `run-policy-${Date.now()}`;
    const request: RunRequest = {
      runId,
      actor: 'boot-test',
      kind: 'build',
      stages: [{ key: 'package', action: 'read', resource: 'image:workspace' }],
    };
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });

    await runtime.runs.request({ runId, kind: request.kind, actor: request.actor });
    await engine.start({ runId, request });
    await done;

    expect(await runtime.runs.statusOf(runId)).toBe('failed');
    expect(sensitiveEffects).toEqual([]);
    const events = await runtime.eventLog.readByRun(runId);
    expect(events.map((event) => event.type)).toContain('stage.denied');
    expect(events.map((event) => event.type)).not.toContain('stage.succeeded');
  }, 30_000);

  it('denies a forged read before starting specification generation', async () => {
    const runId = `run-research-policy-${Date.now()}`;
    const request: RunRequest = {
      runId, actor: 'boot-test', kind: 'research',
      stages: [{
        key: 'specify', action: 'read', resource: 'research:specification',
        params: { goal: 'fixture', market: 'fixture', geography: ['EU'],
          sources: [{ url: 'https://example.invalid/', category: 'community' }] },
      }],
    };
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await runtime.runs.request({ runId, kind: request.kind, actor: request.actor });
    await engine.start({ runId, request });
    await done;
    expect(await runtime.runs.statusOf(runId)).toBe('failed');
    expect(sensitiveEffects).toEqual([]);
    const events = await runtime.eventLog.readByRun(runId);
    expect(events.map((event) => event.type)).toContain('stage.denied');
    expect(events.map((event) => event.type)).not.toContain('stage.succeeded');
  }, 30_000);

  it('denies a forged read on the collect stage before fetching a source', async () => {
    const runId = `run-collect-policy-${Date.now()}`;
    const before = sensitiveEffects.length;
    const request: RunRequest = {
      runId, actor: 'boot-test', kind: 'research',
      stages: [{
        // `collect` reads the web, so the handler is bound to `web_fetch`; this label names a cheaper
        // action the allowlist does grant (`read`), and it must not reach the handler.
        key: 'collect', action: 'read', resource: 'research:sources',
        params: { goal: 'fixture', market: 'fixture', geography: ['EU'],
          sources: [{ url: 'https://example.invalid/', category: 'community' }] },
      }],
    };
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await runtime.runs.request({ runId, kind: request.kind, actor: request.actor });
    await engine.start({ runId, request });
    await done;

    expect(await runtime.runs.statusOf(runId)).toBe('failed');
    expect(sensitiveEffects.length).toBe(before);
    const events = await runtime.eventLog.readByRun(runId);
    expect(events.map((event) => event.type)).toContain('stage.denied');
    expect(JSON.stringify(events)).toMatch(/web_fetch on research:sources/);
  }, 30_000);

  it('refuses a queued request whose product disagrees with its run record', async () => {
    const runId = `run-scope-record-${Date.now()}`;
    const before = sensitiveEffects.length;
    const request: RunRequest = {
      runId, actor: 'boot-test', kind: 'build', productId: 'product-b',
      stages: [{ key: 'stage-a', action: 'read', resource: 'repo' }],
    };
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    // The intent row was written for `product-a`; the payload claims `product-b`.
    await runtime.runs.request({ runId, kind: request.kind, actor: request.actor, productId: 'product-a' });
    await engine.start({ runId, request });
    await done;

    expect(await runtime.runs.statusOf(runId)).toBe('failed');
    expect(sensitiveEffects.length).toBe(before);
    const events = await runtime.eventLog.readByRun(runId);
    expect(events.map((event) => event.type)).toEqual(['run.started', 'run.finished', 'run.scope_mismatch']);
    expect(events.find((event) => event.type === 'run.finished')?.payload).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(events)).toMatch(/product-b.*product-a/);
  }, 30_000);

  it('records a failed research run when the model call it declares is not allowed', async () => {
    const runId = `run-research-model-policy-${Date.now()}`;
    const request: RunRequest = { runId, actor: 'boot-test', kind: 'research',
      stages: [{ key: 'normalize', action: 'read', resource: 'model:extractor',
        params: { goal: 'fixture', market: 'fixture', geography: ['EU'],
          sources: [{ url: 'https://example.invalid/', category: 'community' }] } }] };
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => resolve());
      runtime.worker.once('failed', (_job, error) => reject(error));
    });
    await runtime.runs.request({ runId, kind: request.kind, actor: request.actor });
    await engine.start({ runId, request });
    await done;
    expect(await runtime.runs.statusOf(runId)).toBe('failed');
    // The stage's own label is `read` and the allowlist grants it, but the `model_call` the handler
    // declares is not granted — so the boundary refuses the stage before its body, and the source is
    // never fetched either. Nothing sensitive ran at all.
    expect(sensitiveEffects).toEqual([]);
    const events = await runtime.eventLog.readByRun(runId);
    expect(events.map((event) => event.type)).toContain('stage.denied');
    expect(events.map((event) => event.type)).not.toContain('stage.succeeded');
    expect(JSON.stringify(events)).toMatch(/internal action it declared, 'model_call', is denied/);
  }, 30_000);
});
