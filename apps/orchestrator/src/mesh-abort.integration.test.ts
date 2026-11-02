import { randomUUID } from 'node:crypto';

import { AgentMesh, Orchestrator, fixedVerifier } from '@buildasaas/agent-runtime';
import type { AgentCard } from '@buildasaas/agent-runtime';
import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { DefaultModelGateway, InMemoryCostLedger } from '@buildasaas/model-gateway';
import type { ProviderAdapter } from '@buildasaas/model-gateway';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { CANCEL_POLL_INTERVAL_MS, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const databaseUrl = process.env.DATABASE_URL ?? '';
if (process.env.BUILDASAAS_INTEGRATION_TESTS === '1' && databaseUrl === '') {
  throw new Error('BUILDASAAS_INTEGRATION_TESTS=1 requires DATABASE_URL');
}

const TAG = `mesh-abort-${Date.now()}-${randomUUID().slice(0, 8)}`;

/**
 * The mesh path against real PostgreSQL: a stage carrying a `capability` is dispatched by the single
 * orchestrator to a specialist agent, and that agent's **model call** is what has to stop when the run
 * is canceled.
 *
 * The durable store is the source of the intent (the same `PostgresRunStore.requestCancel` write the
 * API route makes) and the executor's poll is what turns it into an abort. The provider and the agents
 * are fakes: no model was called. What is proved is that the abort reaches a mesh-dispatched call in
 * flight, that no review round and no further stage starts after it, that the stage stays `unresolved`
 * with its claim untouched, and that the mesh records its own task as canceled with no artifact.
 *
 * The binding is part of the same fixture: the stage names `write` on `workspace`, and that is exactly
 * what the backend card declares, so this exercises the authorized path rather than a refusal.
 */
describe.skipIf(databaseUrl === '')('mesh dispatch abort <-> postgres', () => {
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

  const orchestratorCard: AgentCard = {
    id: 'agent:orchestrator',
    role: 'orchestrator',
    displayName: 'Orchestrator',
    capabilities: [],
    skills: [],
    tools: [],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-orchestrator',
    signed: true,
  };
  const backend: AgentCard = {
    id: 'agent:backend',
    role: 'backend',
    displayName: 'Backend',
    capabilities: ['implement-api'],
    skills: [
      {
        id: 'build-api',
        description: 'build',
        inputSchema: '{}',
        outputSchema: '{}',
        authorization: { action: 'write', resource: 'workspace' },
      },
    ],
    tools: ['sandbox_exec'],
    tier: 'M',
    trustInput: 'trusted',
    reviewsRoles: [],
    modelFamily: 'family-a',
    signed: true,
  };
  const critic: AgentCard = {
    id: 'agent:critic',
    role: 'critic',
    displayName: 'Critic',
    capabilities: ['review'],
    skills: [
      {
        id: 'review-artifact',
        description: 'review',
        inputSchema: '{}',
        outputSchema: '{}',
        authorization: { action: 'read', resource: 'artifact:review' },
      },
    ],
    tools: ['read'],
    tier: 'L',
    trustInput: 'trusted',
    reviewsRoles: ['backend'],
    modelFamily: 'family-c',
    signed: true,
  };

  it('aborts the agent’s model call in flight, and leaves the stage unresolved with its claim', async () => {
    const runId = `${TAG}-mesh`;
    const request: RunRequest = {
      runId,
      actor: 'operator',
      kind: 'build',
      stages: [
        {
          key: 'build-api',
          action: 'write',
          resource: 'workspace',
          capability: 'implement-api',
          skillId: 'build-api',
        },
        { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
      ],
    };
    await runs.request({ runId, kind: 'build', actor: 'operator' });

    let agentCalls = 0;
    let modelCalls = 0;
    let reviewDispatched: string | undefined;
    let secondRan = false;
    let abortedAt = 0;
    let cancelAt = 0;
    let cancelIntent: Promise<string> = Promise.resolve('not-requested');
    let releaseProvider!: () => void;
    const providerStarted = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });

    // A provider that never answers on its own: only the caller's abort settles the call.
    const adapter: ProviderAdapter = {
      id: 'local',
      complete: (input) => {
        modelCalls += 1;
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

    const mesh = new AgentMesh(orchestratorCard.id, undefined, {
      resolveProvenance: NO_PROVENANCE,
      authorize: () => ({ result: 'allow', reason: 'allowed by the integration fixture' }),
    });
    mesh.register({ card: orchestratorCard, handle: () => Promise.resolve(null) });
    mesh.register({
      card: backend,
      handle: (skillId, _payload, _task, dispatchOptions) => {
        agentCalls += 1;
        // The mesh hands the worker the run's signal; the worker forwards it to the model call the way
        // the built-in agent path forwards a stage's signal.
        const call = gateway.complete({
          tier: 'S',
          prompt: `never answered (${skillId})`,
          ...(dispatchOptions?.signal === undefined ? {} : { signal: dispatchOptions.signal }),
        });
        // A rejection is expected once the abort fires; handled below and not left unhandled.
        call.catch(() => undefined);
        releaseProvider();
        // The operator's stop, committed through the store the API calls, while the call is in flight.
        cancelAt = Date.now();
        cancelIntent = runs
          .requestCancel(runId, { actor: 'operator:fixture', reason: 'stop the mesh call' })
          .then((intent) => intent.outcome);
        return call;
      },
    });
    mesh.register({
      card: critic,
      handle: (skillId) => {
        reviewDispatched = skillId;
        return Promise.resolve({ score: 0.9 });
      },
    });

    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['write', 'sandbox_exec'] }),
      eventLog: events,
      effects,
      runs,
      handlers: {
        second: {
          run: () => {
            secondRan = true;
            return Promise.resolve({ detail: 'never' });
          },
        },
      },
      orchestrator: new Orchestrator(mesh, fixedVerifier(0.9)),
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute(request);
    await providerStarted;
    expect(await cancelIntent).toBe('requested');

    expect(modelCalls).toBe(1);
    expect(abortedAt).toBeGreaterThan(0);
    // The bound: one poll interval, with headroom for a loaded machine — never the end of the call.
    expect(abortedAt - cancelAt).toBeLessThanOrEqual(CANCEL_POLL_INTERVAL_MS * 6);
    // One agent call, no review round after it, no further stage.
    expect(agentCalls).toBe(1);
    expect(reviewDispatched).toBeUndefined();
    expect(secondRan).toBe(false);
    // The mesh recorded the stop on its own task, and fabricated no artifact from it.
    expect(mesh.tasks().map((task) => task.state)).toEqual(['canceled']);
    expect(mesh.tasks()[0]?.artifacts).toEqual([]);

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
    expect(claim.rows[0]?.stage_key).toBe('build-api');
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
});
