import { PolicyEngine } from '@buildasaas/policy';
import { describe, expect, it } from 'vitest';

import {
  ALERT_RAISED,
  REMEDIATION_ATTEMPTED,
  REMEDIATION_HANDLED,
  REMEDIATION_SETTLED,
  REMEDIATION_STOPPED,
  diagnose,
  runRemediation,
  settleRepairs,
} from './remediation.js';
import type {
  ActionInput,
  ActionOutcome,
  RaisedAlert,
  RemediationDeps,
  RemediationKnowledgeEntry,
  RemediationLogEntry,
  RemediationLogPort,
} from './remediation.js';

/** The log, in memory. `append`/`read` match `PostgresEventLog` structurally. */
class FakeLog implements RemediationLogPort {
  readonly entries: RemediationLogEntry[] = [];
  private nextSeq = 1;

  append(input: {
    actor: string;
    type: string;
    payload: unknown;
    at?: string;
  }): Promise<{ seq: number; hash: string }> {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    this.entries.push({
      seq,
      type: input.type,
      payload: input.payload,
      at: input.at ?? '2026-01-01T00:00:00.000Z',
    });
    return Promise.resolve({ seq, hash: `hash-${String(seq)}` });
  }

  read(limit = 1000): Promise<readonly RemediationLogEntry[]> {
    return Promise.resolve(this.entries.slice(-limit));
  }

  /** Records a fired alert the way `apps/worker`'s `eventLogAlertSink` does. */
  raise(
    alert: Omit<RaisedAlert, 'seq' | 'at'>,
    at = '2026-01-01T00:00:00.000Z',
  ): Promise<{ seq: number; hash: string }> {
    return this.append({ actor: 'system', type: ALERT_RAISED, payload: alert, at });
  }

  types(): string[] {
    return this.entries.map((entry) => entry.type);
  }
}

class FakeKnowledge {
  readonly recorded: RemediationKnowledgeEntry[] = [];

  record(entry: RemediationKnowledgeEntry): Promise<void> {
    this.recorded.push(entry);
    return Promise.resolve();
  }
}

const ALLOWING_POLICY = new PolicyEngine({ allowedActions: ['remediate'] });
/** The default: an empty allowlist denies everything, which is the production default. */
const DENYING_POLICY = new PolicyEngine({ allowedActions: [] });

function applied(detail = 'done', extra: Partial<ActionOutcome> = {}): ActionOutcome {
  return { status: 'applied', detail, ...extra };
}

/**
 * A rollback port that declares it re-authorizes as a live-system action — the contract the loop
 * enforces. Without the declaration the loop refuses the rollback, so every port that expects to run
 * must carry it.
 */
function rollbackPort(
  fn: (input: ActionInput) => Promise<ActionOutcome>,
): (input: ActionInput) => Promise<ActionOutcome> {
  return Object.assign(fn, { liveSystemAuthorized: true as const });
}

function baseDeps(log: FakeLog): RemediationDeps {
  return { log, policy: ALLOWING_POLICY };
}

describe('remediation loop — detect', () => {
  it('reads alert.raised events and ignores a malformed payload', async () => {
    const log = new FakeLog();
    await log.append({ actor: 'system', type: ALERT_RAISED, payload: { rule: 'span.error' } });
    await log.append({ actor: 'system', type: 'run.started', payload: { runId: 'r1' } });

    const report = await runRemediation(baseDeps(log));

    // The malformed alert (no severity/message) is not evidence, and a non-alert event is not read.
    expect(report.detected).toBe(0);
    // With no action port wired, a well-formed alert would only be recommended; nothing was acted on.
    expect(log.types()).toEqual([ALERT_RAISED, 'run.started']);
  });

  it('does not act on an alert that was already handled (redelivery is idempotent)', async () => {
    const log = new FakeLog();
    const raised = await log.raise({
      rule: 'span.error',
      severity: 'critical',
      message: 'span.error: code',
    });
    const acted: number[] = [];
    const deps: RemediationDeps = {
      ...baseDeps(log),
      actions: {
        repair: (input: ActionInput) => {
          acted.push(input.alert.seq);
          return Promise.resolve(applied('repaired', { reference: 'run-repair-1' }));
        },
      },
    };

    const first = await runRemediation(deps);
    const second = await runRemediation(deps);

    expect(raised.seq).toBe(1);
    expect(first.handled).toBe(1);
    expect(second.handled).toBe(0);
    expect(acted).toEqual([1]);
  });
});

describe('remediation loop — diagnose (rules first)', () => {
  it('maps a deployment outcome alert to a rollback and a span error to a repair task', () => {
    expect(
      diagnose({ seq: 1, rule: 'deployment.outcome', severity: 'critical', message: 'x', at: '' })
        .action,
    ).toBe('rollback');
    expect(
      diagnose({ seq: 2, rule: 'span.error', severity: 'critical', message: 'x', at: '' }).action,
    ).toBe('repair-task');
    expect(
      diagnose({ seq: 3, rule: 'cache.hit_rate', severity: 'warning', message: 'x', at: '' })
        .action,
    ).toBe('recommend');
  });
});

describe('remediation loop — decide', () => {
  it('recommends only when the action allowlist is empty (deny-by-default)', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });
    const knowledge = new FakeKnowledge();

    const report = await runRemediation({
      log,
      policy: DENYING_POLICY,
      knowledge,
      actions: { repair: () => Promise.resolve(applied()) },
    });

    expect(report.results[0]?.outcome).toBe('recommended');
    expect(report.results[0]?.detail).toMatch(/policy deny/);
    expect(log.types()).not.toContain(REMEDIATION_ATTEMPTED);
    expect(knowledge.recorded[0]?.outcome).toBe('recommended');
  });

  it('blocks a rollback that has no recorded approval', async () => {
    const log = new FakeLog();
    await log.raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'unverified',
      runId: 'run-1',
    });

    const report = await runRemediation({
      ...baseDeps(log),
      approvals: () => Promise.resolve({ approved: false, by: null }),
      actions: { rollback: () => Promise.resolve(applied()) },
    });

    expect(report.results[0]?.outcome).toBe('blocked');
    expect(log.types()).not.toContain(REMEDIATION_ATTEMPTED);
  });

  it('acts on a rollback once a scripted approver approves it', async () => {
    const log = new FakeLog();
    await log.raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'unverified',
      runId: 'run-1',
    });
    const seen: { runId: string; operations: readonly string[] }[] = [];

    const report = await runRemediation({
      ...baseDeps(log),
      approvals: (input) => {
        seen.push(input);
        return Promise.resolve({ approved: true, by: 'scripted-approver' });
      },
      actions: {
        rollback: rollbackPort(() => Promise.resolve(applied('reverted', { reference: 'dep-0' }))),
      },
      verify: () => Promise.resolve({ outcome: 'verified', detail: 'running rel-0' }),
    });

    expect(report.results[0]?.outcome).toBe('remediated');
    expect(seen[0]?.runId).toBe('run-1');
    expect(seen[0]?.operations[0]).toMatch(/rollback/);
  });
});

describe('remediation loop — the rollback port contract', () => {
  it('refuses a rollback port that does not declare it re-authorizes as a live-system action', async () => {
    const log = new FakeLog();
    await log.raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'unverified',
      runId: 'run-1',
    });

    const report = await runRemediation({
      ...baseDeps(log),
      approvals: () => Promise.resolve({ approved: true, by: 'a' }),
      // A plain function: it does not declare the live-system re-authorization, so it is refused.
      actions: { rollback: () => Promise.resolve(applied('reverted')) },
    });

    expect(report.results[0]?.outcome).toBe('blocked');
    expect(report.results[0]?.detail).toMatch(/live-system action/);
  });
});

describe('remediation loop — act and verify', () => {
  it('reports an applied action that cannot be verified as unresolved, never remediated', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });

    const report = await runRemediation({
      ...baseDeps(log),
      actions: {
        repair: () => Promise.resolve(applied('job queued', { reference: 'run-repair-1' })),
      },
    });

    expect(report.results[0]?.outcome).toBe('unresolved');
    expect(report.results[0]?.detail).toMatch(/not verified/);
  });

  it('treats an action the port refused as a recommendation', async () => {
    const log = new FakeLog();
    await log.raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'unverified',
      runId: 'run-1',
    });

    const report = await runRemediation({
      ...baseDeps(log),
      approvals: () => Promise.resolve({ approved: true, by: 'a' }),
      actions: {
        rollback: rollbackPort(() =>
          Promise.resolve({ status: 'refused', detail: 'no known-good release to return to' }),
        ),
      },
    });

    expect(report.results[0]?.outcome).toBe('recommended');
  });
});

describe('remediation loop — the bound and the breaker', () => {
  it('stops after the bounded number of attempts for one alert', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });
    let calls = 0;

    const report = await runRemediation({
      ...baseDeps(log),
      // One alert, one attempt: the first action runs and fails.
      maxAttempts: 2,
      actions: {
        repair: () => {
          calls += 1;
          return Promise.resolve({ status: 'failed', detail: 'still broken' });
        },
      },
    });

    expect(calls).toBe(1);
    expect(report.results[0]?.outcome).toBe('failed');

    // Re-run with a fresh log that already carries two attempts: the bound refuses a third.
    const boundLog = new FakeLog();
    const alert = await boundLog.raise({
      rule: 'span.error',
      severity: 'critical',
      message: 'span.error: code',
    });
    for (let index = 0; index < 2; index += 1) {
      await boundLog.append({
        actor: 'system',
        type: REMEDIATION_ATTEMPTED,
        payload: { alertSeq: alert.seq, action: 'repair-task' },
      });
    }
    let thirdCall = false;
    const bounded = await runRemediation({
      log: boundLog,
      policy: ALLOWING_POLICY,
      maxAttempts: 2,
      actions: {
        repair: () => {
          thirdCall = true;
          return Promise.resolve(applied());
        },
      },
    });
    expect(bounded.results[0]?.outcome).toBe('exhausted');
    expect(thirdCall).toBe(false);
  });

  it('opens its breaker after consecutive failures and acts on nothing', async () => {
    const log = new FakeLog();
    // Two alerts, both remediations failed, recorded as handled within the window.
    await log.append({
      actor: 'system',
      type: REMEDIATION_HANDLED,
      payload: { alertSeq: 900, outcome: 'failed' },
      at: '2026-01-01T00:00:00.000Z',
    });
    await log.append({
      actor: 'system',
      type: REMEDIATION_HANDLED,
      payload: { alertSeq: 901, outcome: 'failed' },
      at: '2026-01-01T00:00:10.000Z',
    });
    await log.raise(
      { rule: 'span.error', severity: 'critical', message: 'span.error: code' },
      '2026-01-01T00:00:20.000Z',
    );
    let acted = false;

    const report = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T00:01:00.000Z',
      breakerThreshold: 2,
      breakerWindowMs: 60 * 60 * 1000,
      actions: {
        repair: () => {
          acted = true;
          return Promise.resolve(applied());
        },
      },
    });

    expect(report.breakerOpen).toBe(true);
    expect(report.handled).toBe(0);
    expect(acted).toBe(false);
    expect(log.types()).toContain(REMEDIATION_STOPPED);
  });

  it('re-closes the breaker once the failures fall outside the window', async () => {
    const log = new FakeLog();
    await log.append({
      actor: 'system',
      type: REMEDIATION_HANDLED,
      payload: { alertSeq: 900, outcome: 'failed' },
      at: '2026-01-01T00:00:00.000Z',
    });
    await log.append({
      actor: 'system',
      type: REMEDIATION_HANDLED,
      payload: { alertSeq: 901, outcome: 'failed' },
      at: '2026-01-01T00:00:10.000Z',
    });
    await log.raise(
      { rule: 'span.error', severity: 'critical', message: 'span.error: code' },
      '2026-01-01T03:00:00.000Z',
    );

    const report = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T03:00:30.000Z',
      breakerThreshold: 2,
      breakerWindowMs: 60 * 60 * 1000,
      actions: { repair: () => Promise.resolve(applied('repaired')) },
      verify: () => Promise.resolve({ outcome: 'verified', detail: 'suite green' }),
    });

    expect(report.breakerOpen).toBe(false);
    expect(report.results[0]?.outcome).toBe('remediated');
  });

  it('does not trip the breaker on an unresolved (verifier-less) remediation', async () => {
    const log = new FakeLog();
    // Two prior `unresolved` outcomes: unknown or unverifiable, not confirmed failures.
    await log.append({
      actor: 'system',
      type: REMEDIATION_HANDLED,
      payload: { alertSeq: 900, outcome: 'unresolved' },
      at: '2026-01-01T00:00:00.000Z',
    });
    await log.append({
      actor: 'system',
      type: REMEDIATION_HANDLED,
      payload: { alertSeq: 901, outcome: 'unresolved' },
      at: '2026-01-01T00:00:10.000Z',
    });
    await log.raise(
      { rule: 'span.error', severity: 'critical', message: 'span.error: code' },
      '2026-01-01T00:00:20.000Z',
    );

    const report = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T00:01:00.000Z',
      breakerThreshold: 2,
      breakerWindowMs: 60 * 60 * 1000,
      actions: { repair: () => Promise.resolve(applied('repaired')) },
    });

    expect(report.breakerOpen).toBe(false);
    expect(report.results[0]?.outcome).toBe('unresolved');
  });

  it('does not let a throwing action port take down the batch, and records it unresolved', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'first' });
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'second' });

    const report = await runRemediation({
      ...baseDeps(log),
      actions: {
        repair: (input) =>
          input.alert.message === 'first'
            ? Promise.reject(new Error('port exploded'))
            : Promise.resolve(applied('repaired')),
      },
      verify: () => Promise.resolve({ outcome: 'verified', detail: 'suite green' }),
    });

    expect(report.results).toHaveLength(2);
    expect(report.results[0]?.outcome).toBe('unresolved');
    expect(report.results[1]?.outcome).toBe('remediated');
  });
});

describe('remediation loop — the kill switch', () => {
  it('stops before acting when a switch is enabled', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });
    let acted = false;

    const report = await runRemediation({
      ...baseDeps(log),
      killSwitches: { isEnabled: () => Promise.resolve(true) },
      actions: {
        repair: () => {
          acted = true;
          return Promise.resolve(applied());
        },
      },
    });

    expect(report.results[0]?.outcome).toBe('stopped');
    expect(acted).toBe(false);
  });

  it('emits remediation.stopped and no handled marker, so the alert stays resumable', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });

    const stopped = await runRemediation({
      ...baseDeps(log),
      killSwitches: { isEnabled: () => Promise.resolve(true) },
      actions: { repair: () => Promise.resolve(applied()) },
    });

    expect(stopped.results[0]?.outcome).toBe('stopped');
    expect(log.types()).toContain(REMEDIATION_STOPPED);
    // A stop must not consume the alert: no terminal handled marker, and `handled` counts nothing.
    expect(log.types()).not.toContain(REMEDIATION_HANDLED);
    expect(stopped.handled).toBe(0);

    // With the switch lifted, the same alert is still pending and is acted on.
    const resumed = await runRemediation({
      ...baseDeps(log),
      killSwitches: { isEnabled: () => Promise.resolve(false) },
      actions: { repair: () => Promise.resolve(applied('repaired')) },
      verify: () => Promise.resolve({ outcome: 'verified', detail: 'suite green' }),
    });
    expect(resumed.results[0]?.outcome).toBe('remediated');
  });

  it('honours a product-scoped kill switch when a product is named', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });
    const scopes: string[] = [];

    const report = await runRemediation({
      ...baseDeps(log),
      productId: 'proj-1',
      killSwitches: {
        isEnabled: (scope, scopeRef) => {
          scopes.push(`${scope}:${String(scopeRef)}`);
          // Enabled for this product only.
          return Promise.resolve(scope === 'product' && scopeRef === 'proj-1');
        },
      },
      actions: { repair: () => Promise.resolve(applied()) },
    });

    expect(report.results[0]?.outcome).toBe('stopped');
    expect(scopes).toContain('product:proj-1');
  });

  it('stops when the kill-switch store cannot answer (fail closed)', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });

    const report = await runRemediation({
      ...baseDeps(log),
      killSwitches: {
        isEnabled: () => Promise.reject(new Error('store unreachable')),
      },
      actions: { repair: () => Promise.resolve(applied()) },
    });

    expect(report.results[0]?.outcome).toBe('stopped');
  });
});

describe('remediation loop — bounded log and bounded unverified actions', () => {
  it('records a kill-switch stop once per alert, not on every pass', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });
    const deps = {
      ...baseDeps(log),
      killSwitches: { isEnabled: () => Promise.resolve(true) },
      actions: { repair: () => Promise.resolve(applied()) },
    };

    for (let pass = 0; pass < 5; pass += 1) {
      const report = await runRemediation(deps);
      expect(report.results[0]?.outcome).toBe('stopped');
    }

    expect(log.types().filter((type) => type === REMEDIATION_STOPPED)).toHaveLength(1);
  });

  it('opens the breaker once too many actions were applied without verification', async () => {
    const log = new FakeLog();
    for (let i = 0; i < 5; i += 1) {
      await log.raise({
        rule: 'span.error',
        severity: 'critical',
        message: `span.error: ${String(i)}`,
      });
    }
    let repairs = 0;
    const deps = {
      ...baseDeps(log),
      now: () => '2026-01-01T00:10:00.000Z',
      actions: {
        repair: () => {
          repairs += 1;
          return Promise.resolve(applied());
        },
      },
    };

    const first = await runRemediation(deps);
    expect(first.results.every((result) => result.outcome === 'unresolved')).toBe(true);
    expect(repairs).toBe(5);

    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: next' });
    const second = await runRemediation(deps);

    expect(second.breakerOpen).toBe(true);
    expect(repairs).toBe(5);
  });
});

describe('remediation loop — the outcome as knowledge', () => {
  it('records a failed remediation as negative knowledge with its root cause', async () => {
    const log = new FakeLog();
    await log.raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'did not verify',
      runId: 'run-9',
    });
    const knowledge = new FakeKnowledge();

    await runRemediation({
      ...baseDeps(log),
      knowledge,
      approvals: () => Promise.resolve({ approved: true, by: 'a' }),
      actions: {
        rollback: rollbackPort(() =>
          Promise.resolve({ status: 'failed', detail: 'provider refused', projectId: 'proj-1' }),
        ),
      },
    });

    const entry = knowledge.recorded[0];
    expect(entry?.kind).toBe('failure');
    expect(entry?.projectId).toBe('proj-1');
    expect(entry?.scope).toBe('project');
    expect(entry?.failure?.rootCause).toMatch(/release did not verify/);
    expect(entry?.failure?.alternativeThatWorked).toBeNull();
  });

  it('records a verified remediation as a discovery', async () => {
    const log = new FakeLog();
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: code' });
    const knowledge = new FakeKnowledge();

    await runRemediation({
      ...baseDeps(log),
      knowledge,
      actions: { repair: () => Promise.resolve(applied('repaired', { projectId: 'proj-2' })) },
      verify: () => Promise.resolve({ outcome: 'verified', detail: 'suite green' }),
    });

    expect(knowledge.recorded[0]?.kind).toBe('discovery');
    expect(knowledge.recorded[0]?.outcome).toBe('remediated');
    expect(knowledge.recorded[0]?.projectId).toBe('proj-2');
  });
});

describe('a repair task, settled once its run has ended (B4)', () => {
  /** A repair port that queues a run named after the alert, as the worker's does. */
  const queuing = {
    repair: (input: ActionInput) =>
      Promise.resolve(applied('queued', { reference: `remediation-${String(input.alert.seq)}` })),
  };
  const runsOf = (statuses: Map<string, string>) => ({
    statusOf: (runId: string) => Promise.resolve(statuses.get(runId) ?? null),
  });

  async function repairs(log: FakeLog, count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      await log.raise({ rule: 'span.error', severity: 'critical', message: `span.error: ${String(i)}` });
    }
    const report = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T00:10:00.000Z',
      actions: queuing,
    });
    expect(report.results.map((result) => result.outcome)).toEqual(Array(count).fill('unresolved'));
  }

  it('leaves a running repair pending, settles it once its run succeeded, and records what worked', async () => {
    const log = new FakeLog();
    await repairs(log, 1);
    const statuses = new Map([['remediation-1', 'running']]);
    const knowledge = new FakeKnowledge();
    const at = () => '2026-01-01T00:20:00.000Z';

    expect(await settleRepairs({ log, runs: runsOf(statuses), knowledge, now: at })).toEqual({
      settled: [],
      pending: 1,
    });

    statuses.set('remediation-1', 'succeeded');
    const report = await settleRepairs({ log, runs: runsOf(statuses), knowledge, now: at });
    expect(report.settled).toEqual([
      {
        alertSeq: 1,
        rule: 'span.error',
        reference: 'remediation-1',
        outcome: 'remediated',
        detail: "repair run 'remediation-1' succeeded: its checks passed and an independent review accepted it",
      },
    ]);
    expect(log.entries.at(-1)).toMatchObject({ type: REMEDIATION_SETTLED, at: at() });
    expect(knowledge.recorded).toEqual([
      expect.objectContaining({ kind: 'discovery', outcome: 'remediated', reference: 'remediation-1', confidence: 0.5 }),
    ]);

    // Settled once: a redelivered sweep finds nothing to do.
    expect(await settleRepairs({ log, runs: runsOf(statuses), knowledge, now: at })).toEqual({
      settled: [],
      pending: 0,
    });
    expect(knowledge.recorded).toHaveLength(1);
  });

  it('settles a failed or unconverged repair as a failure, which the breaker then counts', async () => {
    const log = new FakeLog();
    await repairs(log, 3);
    const statuses = new Map([
      ['remediation-1', 'failed'],
      ['remediation-2', 'unresolved'],
      ['remediation-3', 'failed'],
    ]);
    const knowledge = new FakeKnowledge();

    // Before they settle, `unresolved` is not a failure, and the breaker stays closed.
    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: before' });
    const before = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T00:15:00.000Z',
      actions: queuing,
      breakerThreshold: 3,
    });
    expect(before.breakerOpen).toBe(false);
    const fourth = before.results[0]?.reference ?? '';
    statuses.set(fourth, 'failed');

    const report = await settleRepairs({ log, runs: runsOf(statuses), knowledge });
    expect(report.settled.map((repair) => [repair.reference, repair.outcome])).toEqual([
      ['remediation-1', 'failed'],
      ['remediation-2', 'failed'],
      ['remediation-3', 'failed'],
      [fourth, 'failed'],
    ]);
    expect(report.settled[1]?.detail).toBe(
      "repair run 'remediation-2' ended unresolved: no repair passed its checks and review",
    );
    expect(knowledge.recorded.every((entry) => entry.kind === 'failure')).toBe(true);

    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: after' });
    const after = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T00:30:00.000Z',
      actions: queuing,
      breakerThreshold: 3,
    });
    expect(after.breakerOpen).toBe(true);
  });

  it('stops counting a settled repair as unverified, so repairs that worked do not stall the loop', async () => {
    const log = new FakeLog();
    await repairs(log, 5);
    const statuses = new Map(
      [1, 2, 3, 4, 5].map((seq) => [`remediation-${String(seq)}`, 'succeeded'] as [string, string]),
    );
    await settleRepairs({ log, runs: runsOf(statuses) });

    await log.raise({ rule: 'span.error', severity: 'critical', message: 'span.error: next' });
    let queued = 0;
    const next = await runRemediation({
      ...baseDeps(log),
      now: () => '2026-01-01T00:20:00.000Z',
      actions: {
        repair: (input: ActionInput) => {
          queued += 1;
          return queuing.repair(input);
        },
      },
    });
    expect(next.breakerOpen).toBe(false);
    expect(queued).toBe(1);
  });
});
