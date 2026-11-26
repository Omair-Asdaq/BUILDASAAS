import { InMemoryEventSink, InMemoryEffectLedger, InMemoryRunStore, RunExecutor } from '@buildasaas/runtime';
import type { ProvenanceResolver, RunRequest, StageApprovalHandoff, StageHandler } from '@buildasaas/runtime';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import { capstoneStages } from '@buildasaas/contracts';
import type { TrustLabel } from '@buildasaas/shared-types';
import { describe, expect, it } from 'vitest';

/**
 * One run, all seven stages of the authoritative proposal, offline.
 *
 * `docs/proposal-pdf/requirements.json` SYS-01 asks that the production worker run all seven stages and
 * tie the handoff artifacts and role-specific permissions to **one** run. This test drives the whole
 * loop the proposal names — Research, Knowledge, Planning, Build, Verification, Deployment, Maintenance
 * — through the single `RunExecutor` the worker uses, with the real deny-by-default `PolicyEngine`, a
 * durable approval for the one irreversible stage (`deploy`), and inert stub handlers (no Docker, no
 * network, no provider). It proves the wiring — that one run carries every stage handoff and that each
 * stage is authorised by its own action — not the model's quality, which a live run measures.
 *
 * The stage list comes from `capstoneStages`, the same builder the worker and the CLI use, so a change
 * to the loop's shape changes this test rather than leaving it asserting a stale list.
 */
/** How a stage reports the artifact it hands to the next one. Every artifact names the run it belongs to. */
function artifactFor(key: string, runId: string): { detail: string } {
  return { detail: `${key} artifact for ${runId}` };
}

/** The provenance the deploy stage derives from: the operator substantiates the staging target. */
const STAGING_PROVENANCE = 'provenance:staging-release';

/**
 * The stage list `capstoneStages` produces, with the one live-system stage (`deploy`) marked trusted
 * with a substantiated provenance so the real policy admits it after an approval, exactly as an
 * operator-substantiated deployment target is admitted in production.
 */
function sevenStageRequest(runId: string): RunRequest {
  const stages = capstoneStages(
    {
      goal: 'Find invoicing pains and build a small tenant-authenticated invoice API',
      market: 'invoicing',
      sources: [{ url: 'https://forum.example/a', category: 'community' as const }],
    },
    { imageBuild: 'build-image', deploy: 'deploy', operate: 'operate', portfolio: 'portfolio' },
  );
  return {
    runId,
    actor: 'agent:worker',
    kind: 'product',
    stages: stages.map((entry) => ({
      ...entry,
      params: entry.params ?? {},
      ...(entry.action === 'deploy'
        ? { trustLabel: 'trusted' as const, provenanceId: STAGING_PROVENANCE }
        : {}),
    })) as RunRequest['stages'],
  };
}

/** A provenance resolver that substantiates only the staging target a deploy would derive from. */
const STAGING_PROVENANCE_RESOLVER: ProvenanceResolver = (id: string): Promise<TrustLabel | null> =>
  Promise.resolve(id === STAGING_PROVENANCE ? 'trusted' : null);

function inertHandlers(runId: string): Record<string, StageHandler> {
  const stage = (key: string): StageHandler => ({
    run: (context) => {
      // A handler cannot see a different run's id: the executor passes the run it was given.
      expect(context.runId).toBe(runId);
      return Promise.resolve(artifactFor(key, context.runId));
    },
  });
  const keys = [
    'scope',
    'discover',
    'collect',
    'normalize',
    'score',
    'concept',
    'specify',
    'plan',
    'code',
    'test',
    'review',
    'build-image',
    'deploy',
    'operate',
    'portfolio',
  ];
  return Object.fromEntries(keys.map((key) => [key, stage(key)]));
}

/** The durable inbox: it approves the one operation that needs a human, and records what it was asked. */
function ownerApproval(
  seen: { stageId: string; operations: string[]; evidence: string[] }[],
): StageApprovalHandoff {
  return {
    raise: (input) => {
      seen.push({ stageId: input.stageId, operations: input.operations, evidence: input.evidence ?? [] });
      return Promise.resolve({
        record: {
          id: 'approval-deploy',
          outcome: 'approved',
          actor: 'owner@local',
          rationale: 'the owner approved the local staging deploy',
        },
      });
    },
  };
}

describe('one run carries all seven stages with role-specific permissions (SYS-01, offline)', () => {
  it('runs Research -> Knowledge -> Planning -> Build -> Verification -> Deployment -> Maintenance in one run', async () => {
    const runId = 'run-seven-stages';
    // The loop's stage list comes from `capstoneStages`; only the deploy stage is marked trusted with a
    // substantiated provenance, the one live-system action a human must approve.
    const request = sevenStageRequest(runId);

    const seen: { stageId: string; operations: string[]; evidence: string[] }[] = [];
    const sink = new InMemoryEventSink();
    const executor = new RunExecutor({
      tracer: new Tracer(),
      // A real, deny-by-default gate that allows exactly the actions the loop uses. `deploy` is
      // irreversible, so it raises an approval; the rest are allowed by their own action, not a bypass.
      policy: new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'generate', 'write', 'sandbox_exec', 'deploy'] }),
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: inertHandlers(runId),
      approvals: ownerApproval(seen),
      resolveProvenance: STAGING_PROVENANCE_RESOLVER,
    });

    const result = await executor.execute(request);

    // One run, every stage, in order, all succeeded — the seven stage keys appear exactly once.
    expect(result.status).toBe('succeeded');
    expect(result.stages.map((entry) => entry.key)).toEqual([
      'scope',
      'discover',
      'collect',
      'normalize',
      'score',
      'concept',
      'specify',
      'plan',
      'code',
      'test',
      'review',
      'build-image',
      'deploy',
      'operate',
      'portfolio',
    ]);
    expect(result.stages.every((entry) => entry.status === 'succeeded')).toBe(true);

    // Every handoff artifact belongs to this one run — nothing is attributed to another.
    expect(result.stages.every((entry) => entry.detail?.endsWith(runId))).toBe(true);
    // Every stage is authorised by its own action, recorded on the stage.
    expect(new Set(result.stages.map((entry) => entry.action))).toEqual(
      new Set(['read', 'web_fetch', 'generate', 'write', 'sandbox_exec', 'deploy']),
    );

    // Role-specific permission: the deploy stage is the only one that reached the human inbox, and it
    // was approved once by the owner. A stage that needed no approval never asked for one.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.stageId).toBe('deploy');
    expect(seen[0]?.operations).toEqual(['deploy on release']);
    expect(seen[0]?.evidence).toContain("irreversible action 'deploy' requires confirmation");
    const types = sink.types();
    expect(types).toContain('stage.approval_granted');
    expect(types).toContain('run.started');
    expect(types).toContain('run.finished');
  });

  it('refuses the deploy handoff when the owner is not granted the role the gate names', async () => {
    // The same run, but the durable inbox answers "denied": the run stops at the deploy stage and performs
    // no later stage — proof that the permission, not the handler list, gates the loop.
    const runId = 'run-seven-denied';
    const request = sevenStageRequest(runId);
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['read', 'web_fetch', 'generate', 'write', 'sandbox_exec', 'deploy'] }),
      eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: inertHandlers(runId),
      approvals: {
        raise: () =>
          Promise.resolve({
            record: { id: 'approval-deploy', outcome: 'denied', actor: 'owner@local', rationale: 'not today' },
          }),
      },
      resolveProvenance: STAGING_PROVENANCE_RESOLVER,
    });

    const result = await executor.execute(request);
    expect(result.status).toBe('failed');
    const deploy = result.stages.find((entry) => entry.key === 'deploy');
    expect(deploy?.status).toBe('denied');
    // Nothing after the denied deploy ran.
    expect(result.stages.map((entry) => entry.key).slice(-2)).not.toContain('portfolio');
  });
});
