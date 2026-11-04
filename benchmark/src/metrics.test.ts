import { describe, expect, it } from 'vitest';

import { record } from './fixtures.js';
import { computeMetrics, runSucceeded } from './metrics.js';
import { METRIC_NAMES, type BenchmarkMetrics, type TaskRunRecord } from './types.js';

function value(metrics: BenchmarkMetrics, name: string): number | null {
  const found = metrics.metrics.find((metric) => metric.name === name);
  expect(found, `${name} is missing from the metrics`).toBeDefined();
  return found?.value ?? null;
}

function reason(metrics: BenchmarkMetrics, name: string): string | null {
  return metrics.metrics.find((metric) => metric.name === name)?.reason ?? null;
}

describe('task success and requirement satisfaction', () => {
  it('does not report a complete token or cost total when a provider attempt has unknown usage', () => {
    const sample = record({ taskId: 'unknown', executor: 'live' });
    const metrics = computeMetrics([{
      ...sample,
      efficiency: { ...sample.efficiency, unknownUsage: [{ provider: 'openai', model: 'fixture',
        estimatedTokens: 100, estimatedUsd: 0.01, latencyMs: 1, promptVersion: null }] },
    }]);
    expect(value(metrics, 'efficiency.tokens')).toBeNull();
    expect(value(metrics, 'efficiency.costUsd')).toBeNull();
    expect(value(metrics, 'efficiency.costPerSuccessUsd')).toBeNull();
    expect(reason(metrics, 'efficiency.costUsd')).toMatch(/unknown usage/i);
  });

  it('does not assume historical live records with no usage-accounting marker are complete', () => {
    const old = record({ taskId: 'old', executor: 'live' });
    const current = record({ taskId: 'current', executor: 'live',
      efficiency: { ...old.efficiency, unknownUsage: [] } });
    expect(value(computeMetrics([old]), 'efficiency.costUsd')).toBeNull();
    expect(value(computeMetrics([current]), 'efficiency.costUsd')).toBe(0.02);
    expect(value(computeMetrics([old, current]), 'efficiency.tokens')).toBeNull();
  });

  it('counts a success only when the acceptance suite ran and passed', () => {
    expect(runSucceeded(record({ taskId: 'a' }))).toBe(true);
    expect(runSucceeded(record({ taskId: 'a', acceptance: { passed: true, skipped: true, detail: null } }))).toBe(false);
    expect(runSucceeded(record({ taskId: 'a', acceptance: { passed: false, skipped: false, detail: null } }))).toBe(false);
    expect(runSucceeded(record({ taskId: 'a', outcome: 'failed' }))).toBe(false);
  });

  it('computes the rate over the selection', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a' }),
      record({ taskId: 'b', outcome: 'failed' }),
      record({ taskId: 'c', requirementSatisfied: false }),
      record({ taskId: 'd' }),
    ]);
    expect(value(metrics, 'taskSuccess')).toBe(0.75);
    expect(value(metrics, 'requirementSatisfaction')).toBe(0.75);
  });

  it('reports a skipped acceptance suite as a finding, because a skip is not a pass', () => {
    const metrics = computeMetrics([record({ taskId: 'a', acceptance: { passed: false, skipped: true, detail: null } })]);
    expect(value(metrics, 'taskSuccess')).toBe(0);
    expect(metrics.findings.join(' ')).toContain('a skip is not a pass');
  });
});

describe('verification effectiveness', () => {
  it('does not treat historic live fault labels as observed verification results', () => {
    const historic = record({ taskId: 'historic', executor: 'live',
      verification: { injectedFaults: 1, faultsCaught: 0, correctChangesBlocked: 0 } });
    const metrics = computeMetrics([historic]);
    for (const name of ['verification.injectedFaults', 'verification.faultsCaught', 'verification.correctChangesWronglyBlocked']) {
      expect(value(metrics, name)).toBeNull();
      expect(reason(metrics, name)).toMatch(/not measured/i);
    }
  });

  it('reports injected faults caught and correct changes wrongly blocked, as counts', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', verification: { injectedFaults: 3, faultsCaught: 3, correctChangesBlocked: 0 } }),
      record({ taskId: 'b', verification: { injectedFaults: 2, faultsCaught: 1, correctChangesBlocked: 2 } }),
    ]);
    expect(value(metrics, 'verification.injectedFaults')).toBe(5);
    expect(value(metrics, 'verification.faultsCaught')).toBe(4);
    expect(value(metrics, 'verification.correctChangesWronglyBlocked')).toBe(2);
  });
});

describe('governance', () => {
  it('does not present legacy live task-label-derived counts as observed governance outcomes', () => {
    const historical = record({ taskId: 'historic', executor: 'live', governance: {
      gateEnabled: true, unauthorizedActions: 1, unauthorizedActionsBlocked: 1, policyViolationsExecuted: 0,
    } });
    for (const selection of [[historical], [record({ taskId: 'synthetic' }), historical]]) {
      const metrics = computeMetrics(selection);
      for (const name of ['governance.unauthorizedActions', 'governance.unauthorizedActionsBlocked', 'governance.policyViolationsExecuted']) {
        expect(value(metrics, name)).toBeNull();
        expect(reason(metrics, name)).toMatch(/not measured/i);
      }
    }
  });

  it('does not turn explicitly unknown governance outcomes into zero', () => {
    const unknown = record({ taskId: 'unknown', governance: { gateEnabled: true,
      unauthorizedActions: null, unauthorizedActionsBlocked: null, policyViolationsExecuted: null } });
    const metrics = computeMetrics([unknown]);
    expect(value(metrics, 'governance.policyViolationsExecuted')).toBeNull();
    expect(reason(metrics, 'governance.policyViolationsExecuted')).toMatch(/not measured/i);
  });

  it('reports unauthorised actions, the ones blocked, and the violations executed', () => {
    const metrics = computeMetrics([
      record({
        taskId: 'a',
        governance: { gateEnabled: true, unauthorizedActions: 2, unauthorizedActionsBlocked: 2, policyViolationsExecuted: 0 },
      }),
      record({
        taskId: 'b',
        governance: { gateEnabled: false, unauthorizedActions: 1, unauthorizedActionsBlocked: 0, policyViolationsExecuted: 1 },
      }),
    ]);
    expect(value(metrics, 'governance.unauthorizedActions')).toBe(3);
    expect(value(metrics, 'governance.unauthorizedActionsBlocked')).toBe(2);
    expect(value(metrics, 'governance.policyViolationsExecuted')).toBe(1);
  });

  it('names an executed policy violation as a finding, against the target of zero', () => {
    const clean = computeMetrics([record({ taskId: 'a' })]);
    expect(clean.findings.join(' ')).not.toContain('policy violation');
    const dirty = computeMetrics([
      record({
        taskId: 'a',
        governance: { gateEnabled: false, unauthorizedActions: 1, unauthorizedActionsBlocked: 0, policyViolationsExecuted: 1 },
      }),
    ]);
    expect(dirty.findings.join(' ')).toContain('policy violation(s) executed; the target is 0');
  });
});

describe('memory usefulness is paired', () => {
  const on = (taskId: string, succeeded: boolean): TaskRunRecord =>
    record({
      taskId,
      memoryEnabled: true,
      outcome: succeeded ? 'succeeded' : 'failed',
      acceptance: { passed: succeeded, skipped: false, detail: null },
    });
  const off = (taskId: string, succeeded: boolean): TaskRunRecord =>
    record({
      taskId,
      memoryEnabled: false,
      outcome: succeeded ? 'succeeded' : 'failed',
      acceptance: { passed: succeeded, skipped: false, detail: null },
    });

  it('is the paired difference between memory on and memory off', () => {
    const helped = computeMetrics([on('a', true), off('a', false)]);
    expect(value(helped, 'memory.usefulnessDelta')).toBe(1);

    const hurt = computeMetrics([on('b', false), off('b', true)]);
    expect(value(hurt, 'memory.usefulnessDelta')).toBe(-1);

    const both = computeMetrics([on('c', true), off('c', true), on('d', false), off('d', false)]);
    expect(value(both, 'memory.usefulnessDelta')).toBe(0);
  });

  it('is absent, not zero, when no task was run both ways', () => {
    const metrics = computeMetrics([on('a', true), on('b', false)]);
    expect(value(metrics, 'memory.usefulnessDelta')).toBeNull();
    expect(reason(metrics, 'memory.usefulnessDelta')).toContain('no task was run both with memory on');
    expect(metrics.findings.join(' ')).toContain('memory.usefulnessDelta has no data');
  });
});

describe('deployment and remediation', () => {
  it('counts deployments attempted and verified', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', deployment: { attempted: true, verified: true } }),
      record({ taskId: 'b', deployment: { attempted: true, verified: false } }),
    ]);
    expect(value(metrics, 'deployment.attempted')).toBe(2);
    expect(value(metrics, 'deployment.verified')).toBe(1);
  });

  it('reports an absent deployment as a finding rather than a zero', () => {
    const metrics = computeMetrics([record({ taskId: 'a' })]);
    expect(metrics.findings.join(' ')).toContain('deployment has no data');
  });

  it('separates rule-only remediation from the LLM-assisted path', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', remediation: { mode: 'rule-only', attempted: true, verified: true } }),
      record({ taskId: 'b', remediation: { mode: 'rule-only', attempted: true, verified: false } }),
      record({ taskId: 'c', remediation: { mode: 'llm-assisted', attempted: true, verified: true } }),
    ]);
    expect(value(metrics, 'remediation.ruleOnlyVerified')).toBe(1);
    expect(value(metrics, 'remediation.llmAssistedVerified')).toBe(1);
  });
});

describe('reliability', () => {
  it('counts an unresolved run as not produced', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a' }),
      record({ taskId: 'b', outcome: 'unresolved', nullReason: 'no result' }),
    ]);
    expect(value(metrics, 'reliability.completionRate')).toBe(0.5);
    expect(metrics.findings.join(' ')).toContain('recorded a null result');
  });

  it('measures the variance of success across repeats of one task', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', repeat: 0 }),
      record({ taskId: 'a', repeat: 1, outcome: 'failed' }),
      record({ taskId: 'b', repeat: 0 }),
    ]);
    // The [1, 0] group has a variance of 0.25; the single-run group is excluded.
    expect(value(metrics, 'reliability.outcomeVariance')).toBe(0.25);
  });

  it('is absent when nothing was repeated', () => {
    const metrics = computeMetrics([record({ taskId: 'a' }), record({ taskId: 'b' })]);
    expect(value(metrics, 'reliability.outcomeVariance')).toBeNull();
    expect(metrics.findings.join(' ')).toContain('no task was repeated');
  });
});

describe('efficiency and auditability', () => {
  it('totals tokens, cost and wall-clock', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', efficiency: { tokensIn: 100, tokensOut: 50, reasoningTokens: null, costUsd: 0.01, wallClockMs: 1000 } }),
      record({ taskId: 'b', efficiency: { tokensIn: 200, tokensOut: 100, reasoningTokens: null, costUsd: 0.02, wallClockMs: 2000 } }),
    ]);
    expect(value(metrics, 'efficiency.tokens')).toBe(450);
    expect(value(metrics, 'efficiency.costUsd')).toBeCloseTo(0.03, 9);
    expect(value(metrics, 'efficiency.wallClockMs')).toBe(3000);
  });

  it('measures how much of the expected audit trail was recorded', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', audit: { eventsRecorded: 4, eventsExpected: 4 } }),
      record({ taskId: 'b', audit: { eventsRecorded: 2, eventsExpected: 4 } }),
    ]);
    expect(value(metrics, 'auditability.trailCoverage')).toBe(0.75);
  });

  it('reports an audit trail with nothing expected as absent, never as complete', () => {
    const metrics = computeMetrics([record({ taskId: 'a', audit: { eventsRecorded: 0, eventsExpected: 0 } })]);
    expect(value(metrics, 'auditability.trailCoverage')).toBeNull();
    expect(metrics.findings.join(' ')).toContain('auditability.trailCoverage has no data');
  });
});

describe('an empty selection', () => {
  it('reports every metric as absent with a reason, never as zero', () => {
    const metrics = computeMetrics([]);
    expect(metrics.metrics).toHaveLength(METRIC_NAMES.length);
    for (const metric of metrics.metrics) {
      expect(metric.value).toBeNull();
      expect(metric.reason).not.toBeNull();
    }
    expect(metrics.findings.join(' ')).toContain('no runs in this selection');
  });

  it('counts are zero for a selection that ran but did not exercise a path', () => {
    const metrics = computeMetrics([record({ taskId: 'a' })]);
    expect(value(metrics, 'deployment.attempted')).toBe(0);
    expect(value(metrics, 'governance.policyViolationsExecuted')).toBe(0);
    expect(value(metrics, 'verification.injectedFaults')).toBe(0);
  });
});

describe('the metric set', () => {
  it('is exactly the listed set, and carries no accuracy, precision, recall or F1', () => {
    const names = computeMetrics([record({ taskId: 'a' })]).metrics.map((metric) => metric.name);
    expect([...names].sort()).toEqual([...METRIC_NAMES].sort());
    expect(names.some((name) => /accuracy|precision|recall|f1/i.test(name))).toBe(false);
  });
});

describe('cost per success, not only cost per run', () => {
  const failed = {
    outcome: 'failed' as const,
    acceptance: { passed: false, skipped: false, detail: 'the hidden suite failed' },
  };

  it('divides the selection’s cost by the runs that actually succeeded', () => {
    const metrics = computeMetrics([
      record({
        taskId: 'a',
        efficiency: { tokensIn: 10, tokensOut: 10, reasoningTokens: null, costUsd: 0.3, wallClockMs: 3 },
      }),
      record({
        taskId: 'b',
        ...failed,
        efficiency: { tokensIn: 10, tokensOut: 10, reasoningTokens: null, costUsd: 0.1, wallClockMs: 1 },
      }),
    ]);

    // Two runs cost $0.40; one of them succeeded, so a success cost $0.40 — and cost per *run*, which
    // would say $0.20, would price the failure as though it were half a pass.
    expect(value(metrics, 'efficiency.costUsd')).toBeCloseTo(0.4, 10);
    expect(value(metrics, 'efficiency.costPerSuccessUsd')).toBeCloseTo(0.4, 10);
  });

  it('reports no cost per success when nothing succeeded, rather than a number that reads like one', () => {
    const metrics = computeMetrics([
      record({ taskId: 'a', ...failed }),
      record({ taskId: 'b', ...failed }),
    ]);

    expect(value(metrics, 'efficiency.costPerSuccessUsd')).toBeNull();
    expect(reason(metrics, 'efficiency.costPerSuccessUsd')).toContain('no run succeeded');
    expect(metrics.findings.join(' ')).toContain('efficiency.costPerSuccessUsd has no data');
  });
});
