import type { DeploymentApprovalHandoff, DeploymentService } from '@buildasaas/deployment';
import type {
  DeploymentRecordData,
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresEventLog,
} from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { AGENT_PATH_STAGE_SPECS } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { REMEDIATION_STAGES, repairStages, runAlertRemediation } from './remediation-job.js';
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

    // No failed deployment means the port has nothing to roll back: a refusal, not an approval gate.
    expect(report.results[0]?.outcome).toBe('recommended');
    expect(report.results[0]?.detail).toMatch(/no failed or unresolved deployment/);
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
              operations: ['rollback web to staging'],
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

  it('raises the deployment operation the service reads, then rolls back once approved', async () => {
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
    const seen: Parameters<DeploymentApprovalHandoff['raise']>[0][] = [];
    let rolledBack = false;
    const service = {
      rollback: () => {
        rolledBack = true;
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
      approvals: { listByRun: () => Promise.resolve([]) },
      rollback: {
        service,
        approvals: {
          raise: (input) => {
            seen.push(input);
            return Promise.resolve({
              record: { id: 'approval-1', outcome: 'approved', actor: 'human:ops', rationale: null },
            });
          },
        },
        store: {
          listByRun: () => Promise.resolve([broken]),
          listByTarget: () => Promise.resolve([broken, known]),
          get: (id: string) =>
            Promise.resolve(
              deploymentRecord({
                deploymentId: id,
                state: 'rolled_back',
                mechanism: 'redeploy-artifact',
              }),
            ),
        },
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.runId).toBe('run-1');
    expect(seen[0]?.operations).toEqual(['rollback web to staging']);
    expect(seen[0]?.evidence).toEqual(['deployment did not verify']);
    expect(rolledBack).toBe(true);
    expect(report.results[0]?.outcome).toBe('remediated');
  });

  it('does not call the deployment service when the operator denies the approval', async () => {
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
    let rolledBack = false;
    const service = {
      rollback: () => {
        rolledBack = true;
        return Promise.resolve({ record: broken, requestedOperation: 'rollback' as const });
      },
    } as unknown as Pick<DeploymentService, 'rollback'>;

    const report = await runAlertRemediation({
      ...base(log),
      approvals: { listByRun: () => Promise.resolve([]) },
      rollback: {
        service,
        approvals: {
          raise: () =>
            Promise.resolve({
              record: { id: 'approval-1', outcome: 'denied', actor: 'human:ops', rationale: 'no' },
            }),
        },
        store: {
          listByRun: () => Promise.resolve([broken]),
          listByTarget: () => Promise.resolve([broken, known]),
          get: () => Promise.resolve(null),
        },
      },
    });

    // A refusal is a recommendation, not a failure: nothing happened to the environment.
    expect(rolledBack).toBe(false);
    expect(report.results[0]?.outcome).toBe('recommended');
    expect(report.results[0]?.detail).toMatch(/denied by human:ops/);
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

  it('appends build-image and deploy to a repair run when both are registered, so the loop can close', () => {
    expect(repairStages({ buildImage: ['build-image'], deploy: ['deploy'] }).map((stage) => stage.key)).toEqual([
      'plan',
      'code',
      'test',
      'review',
      'build-image',
      'deploy',
    ]);
    // With no redeploy wiring the repair is the agent path exactly, unchanged.
    expect(repairStages(undefined).map((stage) => stage.key)).toEqual(['plan', 'code', 'test', 'review']);
  });

  it('verifies a repair from its run record: succeeded is verified, a settled failure is failed, queued is unresolved', async () => {
    const verifiedLog = new FakeLog();
    await verifiedLog.raise('span.error', 'span.error: code');
    const verified = await runAlertRemediation({
      ...base(verifiedLog),
      repair: {
        request: () => Promise.resolve(),
        start: () => Promise.resolve(),
        runStatus: () => Promise.resolve('succeeded'),
      },
    });
    expect(verified.results[0]?.outcome).toBe('remediated');
    expect(verified.results[0]?.detail).toMatch(/repair run remediation-1-1 succeeded/);

    const pendingLog = new FakeLog();
    await pendingLog.raise('span.error', 'span.error: code');
    const pending = await runAlertRemediation({
      ...base(pendingLog),
      repair: {
        request: () => Promise.resolve(),
        start: () => Promise.resolve(),
        runStatus: () => Promise.resolve('running'),
      },
    });
    // A queued repair is unknown, never a success.
    expect(pending.results[0]?.outcome).toBe('unresolved');

    const failedLog = new FakeLog();
    await failedLog.raise('span.error', 'span.error: code');
    const failed = await runAlertRemediation({
      ...base(failedLog),
      repair: {
        request: () => Promise.resolve(),
        start: () => Promise.resolve(),
        runStatus: () => Promise.resolve('failed'),
      },
    });
    expect(failed.results[0]?.outcome).toBe('failed');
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
