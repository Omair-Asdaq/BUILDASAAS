import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PolicyEngine } from '@buildasaas/policy';
import type { RunRequest, StageHandler, StageSpec, AcceptancePort, CheckResult, PathModel } from '@buildasaas/runtime';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { BullMqEngine } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAgentPathHandlers, runWorkspaceSegment } from './agent-path.js';
import type { AgentPathWorkerConfig } from './agent-path.js';
import { integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';
import type { WorkerRuntime } from './main.js';

const redisUrl = process.env.REDIS_URL ?? '';
/** Unique per run: a stale job on a reused queue name would make these assertions ambiguous. */
const QUEUE = `buildasaas-agent-path-${Date.now()}`;

/** Every action the four stages declare, so the boundary's probe of a declaration allows the stage. */
const ALLOWED = 'read,write,sandbox_exec,model_call,egress';

/** Deterministic and offline: the point of this leg is the durable path, not a provider. */
class FakeModel implements PathModel {
  constructor(private readonly reply: (prompt: string) => string) {}
  complete(request: { prompt: string }): Promise<{ text: string; provider: string; model: string; cached: boolean; finishReason: string | null }> {
    return Promise.resolve({ text: this.reply(request.prompt), provider: 'fake', model: 'fake-1', cached: false, finishReason: null });
  }
}

class FakeRunner implements SandboxRunner {
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    return Promise.resolve({
      exitCode: 0,
      stdout: `${request.command.join(' ')} ok`,
      stderr: '',
      timedOut: false,
      durationMs: 1,
    });
  }
}

class PassedAcceptance implements AcceptancePort {
  results(): Promise<readonly CheckResult[]> {
    return Promise.resolve([{ name: 'acceptance:export', status: 'passed', detail: 'ok' }]);
  }
}

const patch = (label: string): string =>
  JSON.stringify({ summary: label, files: [{ path: 'src/app.ts', content: label }] });

const STAGES: StageSpec[] = [
  { key: 'plan', action: 'read', resource: 'model:planner', retrySafe: true },
  { key: 'code', action: 'write', resource: 'workspace', retrySafe: false },
  { key: 'test', action: 'sandbox_exec', resource: 'sandbox:tests', retrySafe: true },
  { key: 'review', action: 'read', resource: 'model:reviewer', retrySafe: true },
];

/**
 * The agent path through the worker's own registry, against real Postgres and Redis.
 *
 * This is the proof the phase asked for: `plan → code → test → review` executes through the running
 * worker's executor, the four effects are recorded applied in `stage_effect`, and the event log stays
 * verifiable. The model, the sandbox and the acceptance leg are fakes, because a provider call and a
 * container are gated separately — this leg is about the durable path being reachable.
 */
const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('agent path <-> postgres + redis', () => {
  let runtime!: WorkerRuntime;
  let engine!: BullMqEngine<RunRequest>;
  const roots: string[] = [];

  function root(): string {
    const dir = mkdtempSync(join(tmpdir(), 'buildasaas-agent-path-it-'));
    roots.push(dir);
    return dir;
  }

  function fakeHandlers(base: string, failAcceptance = false, coderModel?: PathModel, policy?: PolicyEngine,
    runner?: SandboxRunner, acceptance?: AcceptancePort): Record<string, StageHandler> {
    const config: AgentPathWorkerConfig = {
      root: base,
      image: 'node:20',
      checks: [{ name: 'build', command: ['pnpm', 'build'] }],
      acceptance: [],
      egressAllowlist: [],
      maxRevisions: 2,
      coderFamily: 'family-a',
      reviewerFamily: 'family-b',
    };
    return createAgentPathHandlers(config, {
      coder: {
        family: 'family-a',
        tier: 'L',
        model: coderModel ?? new FakeModel((prompt) => (prompt.includes('Decompose') ? '1. add the export' : patch('first'))),
      },
      reviewer: {
        family: 'family-b',
        tier: 'L',
        model: new FakeModel(() => JSON.stringify({ accepted: true, findings: [] })),
      },
      policy: policy ?? new PolicyEngine({ allowedActions: ['read', 'write', 'sandbox_exec', 'model_call', 'egress'] }),
      runner: runner ?? new FakeRunner(),
      acceptance: () => acceptance ?? (failAcceptance
        ? { results: () => Promise.resolve([{ name: 'acceptance:export', status: 'failed' as const, detail: 'fixture failure' }]) }
        : new PassedAcceptance()),
      ...(failAcceptance
        ? { approvals: { raise: () => Promise.resolve({ record: { outcome: 'approved' as const } }) } }
        : {}),
    });
  }

  beforeAll(async () => {
    runtime = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: QUEUE },
    );
    engine = new BullMqEngine<RunRequest>(redisUrl, QUEUE);
  });

  afterAll(async () => {
    await engine.close();
    await runtime.close();
    for (const dir of roots) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists denial of a forged code-stage read before a model call', async () => {
    const base = root();
    const queue = `${QUEUE}-forged-code`;
    let calls = 0;
    const fake: PathModel = { complete: () => {
      calls++;
      return Promise.resolve({ text: patch('unauthorized'), provider: 'fake', model: 'fake', cached: false, finishReason: null });
    } };
    const withHandlers = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: 'read' },
      { queueName: queue, handlers: fakeHandlers(base, false, fake) },
    );
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-forged-${Date.now()}`;
      const request: RunRequest = { runId, actor: 'agent-path-test', kind: 'build',
        stages: [{ key: 'code', action: 'read', resource: 'workspace', params: { spec: 'fixture' } }] };
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor });
      await runEngine.start({ runId, request });
      await done;
      expect(await withHandlers.runs.statusOf(runId)).toBe('failed');
      expect(calls).toBe(0);
      const events = await withHandlers.eventLog.readByRun(runId);
      expect(events.map((event) => event.type)).toContain('stage.denied');
      expect(events.map((event) => event.type)).not.toContain('stage.succeeded');
      expect(existsSync(join(base, 'runs', runWorkspaceSegment(runId)))).toBe(false);
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  }, 60_000);

  it('records a model-call denial after accepting a correctly described plan stage', async () => {
    const base = root();
    const queue = `${QUEUE}-denied-model`;
    let calls = 0;
    const fake: PathModel = { complete: () => {
      calls++;
      return Promise.resolve({ text: 'plan', provider: 'fake', model: 'fake', cached: false, finishReason: null });
    } };
    const withHandlers = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: 'read' },
      { queueName: queue, handlers: fakeHandlers(base, false, fake, new PolicyEngine({ allowedActions: ['read'] })) },
    );
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-denied-model-${Date.now()}`;
      const request: RunRequest = { runId, actor: 'agent-path-test', kind: 'build',
        stages: [{ key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture' } }] };
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor });
      await runEngine.start({ runId, request });
      await done;
      expect(await withHandlers.runs.statusOf(runId)).toBe('failed');
      expect(calls).toBe(0);
      const events = await withHandlers.eventLog.readByRun(runId);
      // The label is correct and the stage's own action is allowed; the `model_call` it **declares** is
      // not, so the boundary refuses the stage before its body and records that as the denial it is.
      expect(events.map((event) => event.type)).toContain('stage.denied');
      expect(JSON.stringify(events)).toMatch(/internal action it declared, 'model_call', is denied/);
      expect(JSON.stringify(events)).toMatch(/action 'model_call' is not allowed/);
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  }, 60_000);

  it('runs plan -> code -> test -> review and records all four effects applied', async () => {
    const base = root();
    const withHandlers = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: `${QUEUE}-run`, handlers: fakeHandlers(base) },
    );
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, `${QUEUE}-run`);
    try {
      const runId = `run-agent-path-${Date.now()}`;
      const request: RunRequest = {
        runId,
        actor: 'agent-path-test',
        kind: 'build',
        stages: STAGES.map((stage) => ({ ...stage, params: { spec: 'add a PDF export endpoint' } })),
      };

      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => {
          resolve();
        });
        withHandlers.worker.once('failed', (_job, error) => {
          reject(error);
        });
      });

      // The intent row first, exactly as the producer writes it (the executor only updates it).
      await withHandlers.runs.request({ runId, kind: 'build', actor: 'agent-path-test' });
      await runEngine.start({ runId, request });
      await done;

      expect(await withHandlers.runs.statusOf(runId)).toBe('succeeded');

      const effects = await withHandlers.pool.query<{ applied: boolean | null }>(
        'SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect WHERE run_id = $1',
        [runId],
      );
      expect(effects.rows).toHaveLength(4);
      expect(effects.rows.every((row) => row.applied === true)).toBe(true);

      const events = (await withHandlers.eventLog.read()).filter((event) =>
        JSON.stringify(event.payload).includes(runId),
      );
      const types = events.map((event) => event.type);
      expect(types.filter((type) => type === 'stage.succeeded')).toHaveLength(4);
      expect(types[types.length - 1]).toBe('run.finished');
      expect(await withHandlers.eventLog.verify()).toEqual({ valid: true, brokenAtSeq: null });

      // The coder's write landed in this run's own workspace under the configured root.
      expect(existsSync(join(base, 'runs', runWorkspaceSegment(runId), 'workspace', 'src', 'app.ts'))).toBe(
        true,
      );
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  }, 60_000);

  it('persists an unresolved run when an acknowledged candidate fails required acceptance', async () => {
    const base = root();
    const queue = `${QUEUE}-failed-acceptance`;
    const withHandlers = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: queue, handlers: fakeHandlers(base, true) },
    );
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-failed-${Date.now()}`;
      const request: RunRequest = {
        runId,
        actor: 'agent-path-test',
        kind: 'build',
        stages: STAGES.map((stage) => ({ ...stage, params: { spec: 'add a PDF export endpoint' } })),
      };
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor });
      await runEngine.start({ runId, request });
      await done;

      expect(await withHandlers.runs.statusOf(runId)).toBe('unresolved');
      const events = await withHandlers.eventLog.readByRun(runId);
      expect(events.some((event) => event.type === 'stage.unresolved')).toBe(true);
      expect(events.some((event) => event.type === 'run.finished' &&
        (event.payload as { status?: string }).status === 'succeeded')).toBe(false);
      expect(events.some((event) => event.type === 'stage.succeeded' &&
        (event.payload as { key?: string }).key === 'test')).toBe(false);
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  }, 60_000);

  it('registers the four agent-path stages in the worker registry when configured', async () => {
    // A dummy provider configuration: building the gateway must not call it, only validate it.
    const withAgentPath = await bootstrapWorker(
      {
        ...process.env,
        POLICY_ALLOWED_ACTIONS: ALLOWED,
        AGENT_PATH_ROOT: root(),
        AGENT_PATH_IMAGE: 'node:20',
        AGENT_PATH_CHECKS: '[{"name":"build","command":["pnpm","build"]}]',
        AGENT_PATH_CODER_FAMILY: 'family-a',
        AGENT_PATH_REVIEWER_FAMILY: 'family-b',
        MODEL_API_KEY: 'not-a-real-key',
        MODEL_BASE_URL: 'https://example.invalid',
        MODEL_NAME: 'test-model',
      },
      { queueName: `${QUEUE}-registry` },
    );
    try {
      expect(Object.keys(withAgentPath.handlers).sort()).toEqual(['code', 'plan', 'review', 'test']);
    } finally {
      await withAgentPath.close();
    }
  }, 60_000);

  it('leaves the registry alone when the agent path is not configured', () => {
    expect(Object.keys(runtime.handlers)).toHaveLength(0);
  });

  it('persists a failed run for a conflicting run and stage project before any model call', async () => {
    const base = root();
    const queue = `${QUEUE}-scope-conflict`;
    let calls = 0;
    const fake: PathModel = { complete: () => {
      calls++;
      return Promise.resolve({ text: 'fixture plan', provider: 'fake', model: 'fake', cached: false, finishReason: null });
    } };
    const withHandlers = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: queue, handlers: fakeHandlers(base, false, fake) },
    );
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-scope-${Date.now()}`;
      const request: RunRequest = { runId, actor: 'agent-path-test', kind: 'build', productId: 'product-a',
        stages: [{ key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture', projectId: 'product-b' } }] };
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor, productId: 'product-a' });
      await runEngine.start({ runId, request });
      await done;
      expect(await withHandlers.runs.statusOf(runId)).toBe('failed');
      expect(calls).toBe(0);
      const events = await withHandlers.eventLog.readByRun(runId);
      expect(events.map((event) => event.type)).not.toContain('stage.succeeded');
      expect(existsSync(join(base, 'runs', runWorkspaceSegment(runId)))).toBe(false);
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  });

  it('records unresolved when a persisted plan is replayed without its worker session', async () => {
    const base = root();
    const queue = `${QUEUE}-lost-session`;
    let calls = 0;
    const fake: PathModel = { complete: () => {
      calls++;
      return Promise.resolve({ text: patch('fixture'), provider: 'fake', model: 'fake', cached: false, finishReason: null });
    } };
    const withHandlers = await bootstrapWorker({ ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: queue, handlers: fakeHandlers(base, false, fake) });
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-lost-session-${Date.now()}`;
      const request: RunRequest = { runId, actor: 'agent-path-test', kind: 'build', stages: [
        { key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture' } },
        { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture' } },
      ] };
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor });
      const key = { runId, stageKey: 'plan', effectKey: 'plan' };
      expect(await withHandlers.effects.claim(key, 'read', 'fixture-owner')).toBe('claimed');
      await withHandlers.effects.complete(key, 'fixture prior plan', 'fixture-owner');
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await runEngine.start({ runId, request });
      await done;
      expect(await withHandlers.runs.statusOf(runId)).toBe('unresolved');
      expect(calls).toBe(0);
      const events = await withHandlers.eventLog.readByRun(runId);
      expect(events.map((event) => event.type)).toContain('stage.idempotent_replay');
      expect(events.map((event) => event.type)).toContain('stage.unresolved');
      expect(existsSync(join(base, 'runs', runWorkspaceSegment(runId)))).toBe(false);
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  });

  it('persists failure when an unscoped run changes project between stages', async () => {
    const base = root();
    const queue = `${QUEUE}-scope-change`;
    let calls = 0;
    const fake: PathModel = { complete: () => {
      calls++;
      return Promise.resolve({ text: calls === 1 ? 'fixture plan' : patch('fixture'),
        provider: 'fake', model: 'fake', cached: false, finishReason: null });
    } };
    const withHandlers = await bootstrapWorker({ ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: queue, handlers: fakeHandlers(base, false, fake) });
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-scope-change-${Date.now()}`;
      const request: RunRequest = { runId, actor: 'agent-path-test', kind: 'build', stages: [
        { key: 'plan', action: 'read', resource: 'model:planner', params: { spec: 'fixture', projectId: 'product-a' } },
        { key: 'code', action: 'write', resource: 'workspace', params: { spec: 'fixture', projectId: 'product-b' } },
      ] };
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor });
      await runEngine.start({ runId, request });
      await done;
      expect(await withHandlers.runs.statusOf(runId)).toBe('failed');
      expect(calls).toBe(1);
      expect(existsSync(join(base, 'runs', runWorkspaceSegment(runId), 'workspace', 'src', 'app.ts'))).toBe(false);
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  });

  it('persists a failure when a product switch stops acceptance after a fake check', async () => {
    const base = root();
    const queue = `${QUEUE}-product-switch`;
    let stopped = false;
    let acceptanceCalls = 0;
    const policy = new PolicyEngine({ allowedActions: ['sandbox_exec'], liveKillSwitches: () => stopped
      ? [{ scope: 'product', scopeRef: 'product-a', enabled: true, reason: 'fixture switch' }] : [] });
    const runner: SandboxRunner = { run: () => {
      stopped = true;
      return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
    } };
    const acceptance: AcceptancePort = { results: () => { acceptanceCalls++; return Promise.resolve([]); } };
    const withHandlers = await bootstrapWorker({ ...process.env, POLICY_ALLOWED_ACTIONS: ALLOWED },
      { queueName: queue, handlers: fakeHandlers(base, false, undefined, policy, runner, acceptance) });
    const runEngine = new BullMqEngine<RunRequest>(redisUrl, queue);
    try {
      const runId = `run-agent-product-switch-${Date.now()}`;
      const request: RunRequest = { runId, actor: 'agent-path-test', kind: 'build', productId: 'product-a',
        stages: [{ key: 'test', action: 'sandbox_exec', resource: 'sandbox:tests', params: { spec: 'fixture' } }] };
      const done = new Promise<void>((resolve, reject) => {
        withHandlers.worker.once('completed', () => resolve());
        withHandlers.worker.once('failed', (_job, error) => reject(error));
      });
      await withHandlers.runs.request({ runId, kind: request.kind, actor: request.actor, productId: 'product-a' });
      await runEngine.start({ runId, request });
      await done;
      expect(await withHandlers.runs.statusOf(runId)).toBe('failed');
      expect(acceptanceCalls).toBe(0);
      const events = await withHandlers.eventLog.readByRun(runId);
      expect(events.map((event) => event.type)).not.toContain('stage.succeeded');
    } finally {
      await runEngine.close();
      await withHandlers.close();
    }
  });
});
