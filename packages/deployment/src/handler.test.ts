import { PolicyEngine } from '@buildasaas/policy';
import {
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  RunExecutor,
} from '@buildasaas/runtime';
import type { StageContext, StageHandler, StageOutcome, StageSpec } from '@buildasaas/runtime';
import { Tracer } from '@buildasaas/observability';
import { describe, expect, it } from 'vitest';

import { createDeploymentHandler, deploymentBinding } from './handler.js';
import type { DeploymentApprovalHandoff } from './handler.js';
import { InMemoryDeploymentStore } from './in-memory-store.js';
import type { DeploymentServiceDeps } from './service.js';
import { SimulatedDeploymentProvider } from './simulated-provider.js';

type Outcome = 'approved' | 'denied' | 'edited' | 'escalated';

/** A human-only policy: every deploy needs an approval, which the handoff below supplies (or not). */
function setup(decision: Outcome) {
  const approval = { approved: false, operations: [] as string[] };
  const raised: string[][] = [];
  const checked: string[][] = [];
  const provider = new SimulatedDeploymentProvider();
  const store = new InMemoryDeploymentStore();
  const deps: DeploymentServiceDeps = {
    provider,
    policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
    store,
    events: new InMemoryEventSink(),
    environments: () => Promise.resolve(['staging']),
    resolveProvenance: (id) => Promise.resolve(id === 'prov-1' ? 'trusted' : null),
    approvals: (input) => {
      checked.push(input.operations);
      const approved = approval.approved && input.operations.every((operation) => approval.operations.includes(operation));
      return Promise.resolve({ approved, by: approved ? 'ops' : null });
    },
  };
  const approvals: DeploymentApprovalHandoff = {
    raise: (input) => {
      raised.push(input.operations);
      approval.operations = [...input.operations];
      // The operator's decision lands in the approval store the service reads.
      approval.approved = decision === 'approved';
      return Promise.resolve({ record: { outcome: decision } });
    },
  };
  const handler = createDeploymentHandler(deps, {
    actor: 'agent:devops',
    provenanceId: 'prov-1',
    approvals,
  });
  return { handler, raised, checked, provider, store };
}

const context: StageContext = {
  runId: 'run-approve',
  stageKey: 'deploy',
  params: {
    environment: 'staging',
    projectId: 'proj-1',
    service: 'api',
    release: {
      releaseId: 'rel-1',
      artifactId: 'art-1',
      digest: 'a'.repeat(64),
      source: `registry/api@sha256:${'a'.repeat(64)}`,
      verification: { passed: true, reference: 'build-1' },
    },
  },
  span: { setAttribute: () => undefined } as unknown as StageContext['span'],
};

describe('deployment stage approvals', () => {
  it('raises the exact operation the service checks, and resumes the deployment once approved', async () => {
    const { handler, raised, checked } = setup('approved');

    const result = await handler.run(context);

    expect(raised).toHaveLength(1);
    expect(raised[0]?.[0]).toContain('"projectId":"proj-1"');
    expect(raised[0]?.[0]).toContain('"releaseId":"rel-1"');
    expect(raised[0]?.[0]).toContain(`"digest":"${'a'.repeat(64)}"`);
    expect(raised[0]?.[0]).toMatch(/action-sha256:[a-f0-9]{64}/);
    expect(checked.at(-1)).toEqual(raised[0]);
    expect(result.detail).toMatch(/succeeded/);
  });

  it('fails the stage when an operator denies it', async () => {
    const { handler } = setup('denied');
    const error = await handler.run(context).catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('failed');
  });

  it('leaves the stage unresolved when nobody decides in time', async () => {
    const { handler } = setup('escalated');
    const error = await handler.run(context).catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('unresolved');
  });
});

/**
 * The registration binds itself to the operation its **params** select — a resolver, because no static
 * resource can describe a target that arrives with the work. These cases pin both halves: the label the
 * resolver derives, and that the executor refuses a stage whose label disagrees *before* the service is
 * called. `DeploymentService` is untouched: it still authorizes `deploy` from trusted state.
 */
describe('deployment stage binding', () => {
  /** The stage a release run carries: what `apps/worker/src/release.ts` builds, minus the run id. */
  const releaseStage = (overrides: Partial<StageSpec> = {}): StageSpec => ({
    key: 'deploy',
    action: 'request_deploy',
    resource: 'deployment:proj-1:staging',
    params: context.params,
    ...overrides,
  });

  function execute(handler: StageHandler, stage: StageSpec) {
    const decisions: string[] = [];
    const effects = new InMemoryEffectLedger();
    const runs = new InMemoryRunStore();
    const exec = new RunExecutor({
      tracer: new Tracer(),
      // Allows everything: a denial below can only be the registration's binding.
      policy: {
        authorize: (input) => {
          decisions.push(`${input.action} ${input.resource}`);
          return { result: 'allow', reason: 'fixture allow', at: 'now' };
        },
      },
      eventLog: new InMemoryEventSink(),
      effects,
      runs,
      handlers: { deploy: handler },
      resolveProvenance: NO_PROVENANCE,
    });
    return {
      decisions,
      effects,
      runs,
      result: exec.execute({ runId: 'run-deploy', actor: 'agent:devops', kind: 'release', stages: [stage] }),
    };
  }

  /** True when nothing holds this effect: the stage never reached the claim. */
  const unclaimed = async (effects: InMemoryEffectLedger): Promise<boolean> =>
    (await effects.claim(
      { runId: 'run-deploy', stageKey: 'deploy', effectKey: 'deploy' },
      'request_deploy',
      'observer',
    )) === 'claimed';

  it('derives the release request its params select, and nothing when it cannot', () => {
    const bindingOf = (params: Record<string, unknown>) => deploymentBinding({ ...context, params });

    expect(bindingOf(context.params)).toEqual({
      action: 'request_deploy',
      resource: 'deployment:proj-1:staging',
    });
    // `rollbackOf` is what makes the body call `rollback`, so it is what changes the action here.
    expect(bindingOf({ ...context.params, rollbackOf: 'dep-7' })).toEqual({
      action: 'request_rollback',
      resource: 'deployment:proj-1:staging',
    });
    // Malformed or undescribable targets: no operation is claimed, so the executor refuses the stage.
    expect(bindingOf({ ...context.params, environment: undefined })).toBeUndefined();
    expect(bindingOf({ ...context.params, projectId: '' })).toBeUndefined();
    expect(bindingOf({ ...context.params, environment: 'qa' })).toBeUndefined();
    expect(bindingOf({})).toBeUndefined();
  });

  it('reaches the service with the derived request when the stage label matches', async () => {
    const { handler, provider, store } = setup('approved');
    const { decisions, result } = execute(handler, releaseStage());

    const run = await result;

    expect(run.stages[0]?.status).toBe('succeeded');
    expect(decisions).toEqual(['request_deploy deployment:proj-1:staging']);
    expect(provider.calls().deploy).toHaveLength(1);
    expect(store.all().map((record) => record.target)).toEqual([
      { projectId: 'proj-1', environment: 'staging', service: 'api' },
    ]);
  });

  it('denies a forged action before the service is called, and takes no claim', async () => {
    const { handler, provider, store } = setup('approved');
    const { decisions, effects, result } = execute(handler, releaseStage({ action: 'read' }));

    const run = await result;

    expect(run.stages[0]?.status).toBe('denied');
    expect(run.stages[0]?.detail).toContain('must request request_deploy on deployment:proj-1:staging');
    expect(decisions).toEqual([]);
    expect(provider.calls()).toEqual({ deploy: [], rollback: [] });
    expect(store.all()).toEqual([]);
    expect(await unclaimed(effects)).toBe(true);
  });

  it('denies a label naming another target before the service is called', async () => {
    const { handler, provider, store } = setup('approved');
    // A real target, and not the one the params select: this is what a caller-supplied resource is.
    const { result } = execute(handler, releaseStage({ resource: 'deployment:proj-1:production' }));

    const run = await result;

    expect(run.stages[0]?.status).toBe('denied');
    expect(provider.calls()).toEqual({ deploy: [], rollback: [] });
    expect(store.all()).toEqual([]);
  });

  it('refuses a malformed target before the service is called', async () => {
    const { handler, provider, store } = setup('approved');
    const { result } = execute(
      handler,
      releaseStage({ params: { ...context.params, environment: 'nowhere' } }),
    );

    const run = await result;

    expect(run.stages[0]?.status).toBe('denied');
    expect(run.stages[0]?.detail).toContain('no stage parameter establishes');
    expect(provider.calls()).toEqual({ deploy: [], rollback: [] });
    expect(store.all()).toEqual([]);
  });
});
