import type { DeploymentService } from '@buildasaas/deployment';
import type {
  DeploymentRecordData,
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresEventLog,
} from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { AGENT_PATH_STAGE_SPECS } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { REMEDIATION_STAGES, runAlertRemediation } from './remediation-job.js';
import type { RepairQueue, RemediationJobDeps } from './remediation-job.js';

/** A complete deployment record, so the store fakes satisfy the real store's structural type. */
function deploymentRecord(overrides: Partial<DeploymentRecordData> = {}): DeploymentRecordData {
  return {
    deploymentId: 'dep-1',
    runId: 'run-1',
    target: { projectId: 'proj-1', environment: 'staging', service: 'web' },
    release: {
      releaseId: 'rel-2',
      artifactId: 'art-2',
      digest: 'b'.repeat(64),
      source: 'img:2',
      verification: { passed: true, reference: 'build-2' },
    },
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state: 'failed',
    reason: 'did not verify',
    provider: 'simulated',
    providerDeploymentId: null,
    findings: [],
    verification: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

/** A minimal event log: `append` with `read` is all the loop asks for. */
class FakeLog {
  readonly entries: { seq: number; type: string; payload: unknown; at: string }[] = [];
  private nextSeq = 1;

  append(input: { actor: string; type: string; payload: unknown; at?: string }): Promise<{ seq: number; hash: string }> {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    this.entries.push({
      seq,
      type: input.type,
      payload: input.payload,
      at: input.at ?? '2026-01-01T00:00:00.000Z',
    });
    return Promise.resolve({ seq, hash: `h${String(seq)}` });
  }

  read(limit = 1000): Promise<readonly { seq: number; type: string; payload: unknown; at: string }[]> {
    return Promise.resolve(this.entries.slice(-limit));
  }

  raise(rule: string, message: string, runId?: string): Promise<{ seq: number; hash: string }> {
    return this.append({
      actor: 'system',
      type: 'alert.raised',
      payload: {
        rule,
        severity: 'critical',
        message,
        ...(runId === undefined ? {} : { runId }),
      },
    });
  }
}

const ALLOW = new PolicyEngine({ allowedActions: ['remediate'] });

function base(log: FakeLog): RemediationJobDeps {
  return {
    eventLog: log as unknown as PostgresEventLog,
    policy: ALLOW,
    killSwitches: { isEnabled: () => Promise.resolve(false) },
  };
}

describe('the alert consumer wiring', () => {
  it('derives its stages from the agent path’s own specs, not a copy that can drift', () => {
    expect(REMEDIATION_STAGES).toEqual([...AGENT_PATH_STAGE_SPECS]);
    expect(REMEDIATION_STAGES.map((stage) => stage.key)).toEqual(['plan', 'code', 'test', 'review']);
  });

  it('recommends only when no rollback or repair path is wired', async () => {
    const log = new FakeLog();
    await log.raise('span.error', 'span.error: code');

    const report = await runAlertRemediation(base(log));

    expect(report.results[0]?.outcome).toBe('recommended');
    expect(report.results[0]?.detail).toMatch(/no 'repair-task' action is wired/);
  });

  it('refuses a rollback for a run with no failed deployment, rather than inventing one', async () => {
    const log = new FakeLog();
    await log.raise('deployment.outcome', 'deployment did not verify', 'run-1');
    const service = {} as unknown as Pick<DeploymentService, 'rollback'>;

    const report = await runAlertRemediation({
      ...base(log),
      approvals: {
        listByRun: () => Promise.resolve([]),
      },
      rollback: {
        service,
        store: {
          listByRun: () => Promise.resolve([]),
          listByTarget: () => Promise.resolve([]),
          get: () => Promise.resolve(null),
        },
      },
    });

    expect(report.results[0]?.outcome).toBe('blocked');
  });

  it('rolls back to the last known-good release for the same target, then verifies it', async () => {
    const log = new FakeLog();
    await log.raise('deployment.outcome', 'deployment did not verify', 'run-1');

    const broken = deploymentRecord();
    const known = deploymentRecord({
      deploymentId: 'dep-good',
      state: 'succeeded',
      release: {
        releaseId: 'rel-1',
        artifactId: 'art-1',
        digest: 'a'.repeat(64),
        source: 'img:1',
        verification: { passed: true, reference: 'build-1' },
      },
    });

    let rolledBackTo: string | null = null;
    let rolledBackFrom: string | null = null;
    const service = {
      rollback: (request: { release: { releaseId: string }; rollbackOf: string }) => {
        rolledBackTo = request.release.releaseId;
        rolledBackFrom = request.rollbackOf;
        return Promise.resolve({
          record: deploymentRecord({
            deploymentId: 'dep-rollback',
            state: 'rolled_back',
            mechanism: 'redeploy-artifact',
            reason: 'verified',
            rollbackOf: 'dep-1',
          }),
          requestedOperation: 'rollback' as const,
        });
      },
    } as unknown as Pick<DeploymentService, 'rollback'>;

    const report = await runAlertRemediation({
      ...base(log),
      approvals: {
        listByRun: () =>
          Promise.resolve([
            {
              outcome: 'approved',
              actor: 'human:omair',
              operations: [`rollback run:run-1 for alert deployment.outcome`],
            },
          ]),
      } as unknown as Pick<PostgresApprovalStore, 'listByRun'>,
      rollback: {
        service,
        store: {
          listByRun: () => Promise.resolve([broken]),
          listByTarget: () => Promise.resolve([broken, known]),
          get: (id: string) =>
            Promise.resolve(
              deploymentRecord({ deploymentId: id, state: 'rolled_back', mechanism: 'redeploy-artifact' }),
            ),
        },
      },
    });

    expect(report.results[0]?.outcome).toBe('remediated');
    expect(rolledBackTo).toBe('rel-1');
    expect(rolledBackFrom).toBe('dep-1');
  });

  it('queues a repair run under its own id, with the agent path stages', async () => {
    const log = new FakeLog();
    await log.raise('span.error', 'span.error: code');
    const started: { runId: string; stages: string[] }[] = [];
    const requested: string[] = [];

    const repair: RepairQueue = {
      request: (input) => {
        requested.push(input.runId);
        return Promise.resolve();
      },
      start: (input) => {
        started.push({ runId: input.runId, stages: input.request.stages.map((stage) => stage.key) });
        return Promise.resolve();
      },
    };

    const report = await runAlertRemediation({ ...base(log), repair });

    expect(requested).toEqual(['remediation-1-1']);
    expect(started[0]?.runId).toBe('remediation-1-1');
    expect(started[0]?.stages).toEqual(REMEDIATION_STAGES.map((stage) => stage.key));
    // A repair task cannot be verified from here, so it is never reported as a success.
    expect(report.results[0]?.outcome).toBe('unresolved');
  });

  it('settles a queued repair on a later pass, from the status of its run, before the loop decides', async () => {
    const log = new FakeLog();
    await log.raise('span.error', 'span.error: code');
    const repair: RepairQueue = { request: () => Promise.resolve(), start: () => Promise.resolve() };
    const statuses = new Map<string, string>();
    const runs = { statusOf: (runId: string) => Promise.resolve(statuses.get(runId) ?? null) };

    // The sweep runs before the loop: on the pass that queues the repair there is nothing to settle yet.
    const first = await runAlertRemediation({ ...base(log), repair, runs });
    expect(first.results[0]?.outcome).toBe('unresolved');
    expect(first.settled).toEqual({ settled: [], pending: 0 });

    const running = await runAlertRemediation({ ...base(log), repair, runs });
    expect(running.settled).toEqual({ settled: [], pending: 1 });

    statuses.set('remediation-1-1', 'succeeded');
    const second = await runAlertRemediation({ ...base(log), repair, runs });
    expect(second.settled?.settled).toEqual([
      expect.objectContaining({ reference: 'remediation-1-1', outcome: 'remediated' }),
    ]);
    expect(log.entries.some((entry) => entry.type === 'remediation.settled')).toBe(true);
  });

  it('records the outcome as knowledge through the governor, labelled untrusted', async () => {
    const log = new FakeLog();
    await log.raise('span.error', 'span.error: code');
    const observed: unknown[] = [];
    const governor = {
      observe: (observation: unknown) => {
        observed.push(observation);
        return Promise.resolve({});
      },
    } as unknown as Pick<MemoryGovernor, 'observe'>;

    await runAlertRemediation({
      ...base(log),
      knowledge: governor,
      repair: {
        request: () => Promise.resolve(),
        start: () => Promise.resolve(),
      },
    });

    const observation = observed[0] as { kind: string; evidence: { trustLabel: string }[]; at: string };
    expect(observation.kind).toBe('discovery');
    expect(observation.evidence[0]?.trustLabel).toBe('untrusted');
  });
});
