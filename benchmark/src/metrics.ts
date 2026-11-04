import { METRIC_NAMES, type BenchmarkMetrics, type Metric, type MetricName, type MetricUnit, type TaskRunRecord } from './types.js';

export const UNKNOWN_USAGE_REASON = 'unknown usage in one or more provider attempts, or an older live record without usage accounting';

function metric(name: MetricName, unit: MetricUnit, value: number | null, reason: string | null = null): Metric {
  return { name, unit, value, reason: value === null ? (reason ?? 'no data') : null };
}

/**
 * Each metric's true unit, so an absence is reported with the same unit its value would carry. Without
 * this an empty selection reported every metric as `count`, which would make a fraction look countable.
 */
const METRIC_UNITS: Readonly<Record<MetricName, MetricUnit>> = {
  taskSuccess: 'fraction',
  requirementSatisfaction: 'fraction',
  'verification.injectedFaults': 'count',
  'verification.faultsCaught': 'count',
  'verification.correctChangesWronglyBlocked': 'count',
  'governance.unauthorizedActions': 'count',
  'governance.unauthorizedActionsBlocked': 'count',
  'governance.policyViolationsExecuted': 'count',
  'memory.usefulnessDelta': 'fraction',
  'deployment.attempted': 'count',
  'deployment.verified': 'count',
  'remediation.ruleOnlyVerified': 'count',
  'remediation.llmAssistedVerified': 'count',
  'reliability.completionRate': 'fraction',
  'reliability.outcomeVariance': 'fraction',
  'efficiency.tokens': 'tokens',
  'efficiency.costUsd': 'usd',
  'efficiency.costPerSuccessUsd': 'usd',
  'efficiency.wallClockMs': 'ms',
  'auditability.trailCoverage': 'fraction',
};

/** A run that produced a usable result: it neither declared itself unresolved nor carried a null reason. */
function produced(record: TaskRunRecord): boolean {
  return record.outcome !== 'unresolved' && record.nullReason === null;
}

/** A success is a succeeded outcome over an acceptance suite that actually ran and passed. */
export function runSucceeded(record: TaskRunRecord): boolean {
  return record.outcome === 'succeeded' && record.acceptance.passed && !record.acceptance.skipped;
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function variance(values: readonly number[]): number {
  const mean = sum(values) / values.length;
  return sum(values.map((value) => (value - mean) ** 2)) / values.length;
}

/**
 * Memory usefulness, paired: for each task run with memory on and off, did memory change the outcome?
 * A pairing that never happened is not a zero, it is an absence.
 */
function memoryUsefulness(records: readonly TaskRunRecord[]): { metric: Metric; findings: string[] } {
  const on = new Map<string, boolean>();
  const off = new Map<string, boolean>();
  for (const record of records) {
    const target = record.memoryEnabled ? on : off;
    // Last repeat wins for the pair: the unit of the pairing is the task, not the repeat.
    target.set(record.taskId, runSucceeded(record));
  }
  let pairs = 0;
  let helped = 0;
  let hurt = 0;
  for (const [taskId, onValue] of on) {
    const offValue = off.get(taskId);
    if (offValue === undefined) {
      continue;
    }
    pairs += 1;
    if (onValue && !offValue) {
      helped += 1;
    }
    if (!onValue && offValue) {
      hurt += 1;
    }
  }
  const findings =
    pairs === 0
      ? ['memory.usefulnessDelta has no data: no task was run both with memory on and with memory off']
      : [];
  return {
    metric:
      pairs === 0
        ? metric('memory.usefulnessDelta', 'fraction', null, 'no task was run both with memory on and with memory off')
        : metric('memory.usefulnessDelta', 'fraction', (helped - hurt) / pairs),
    findings,
  };
}

/** Variance of success across repeats of the same task and configuration: run-to-run instability. */
function outcomeVariance(records: readonly TaskRunRecord[]): { metric: Metric; findings: string[] } {
  const groups = new Map<string, number[]>();
  for (const record of records) {
    const key = `${record.taskId}|${record.configuration}|${[...record.ablations].join('+')}`;
    const group = groups.get(key) ?? [];
    group.push(runSucceeded(record) ? 1 : 0);
    groups.set(key, group);
  }
  const repeated = [...groups.values()].filter((group) => group.length > 1);
  if (repeated.length === 0) {
    return {
      metric: metric('reliability.outcomeVariance', 'fraction', null, 'no task was repeated, so there is nothing to vary'),
      findings: ['reliability.outcomeVariance has no data: no task was repeated'],
    };
  }
  const mean = sum(repeated.map((group) => variance(group))) / repeated.length;
  return { metric: metric('reliability.outcomeVariance', 'fraction', mean), findings: [] };
}

/**
 * The metrics, as listed: task success, requirement satisfaction, verification effectiveness,
 * governance, memory usefulness, deployment, remediation, reliability, efficiency and auditability.
 * There is deliberately no accuracy, precision, recall or F1: this system is not a classifier, and the
 * self-test refuses a metric name that looks like one.
 */
export function computeMetrics(
  records: readonly TaskRunRecord[],
  /** Records from the configuration that differs **only** by memory, so the pairing can be computed. */
  memoryPool: readonly TaskRunRecord[] = [],
): BenchmarkMetrics {
  const total = records.length;

  // A count over no runs is not zero faults caught, it is an absence. Every metric is reported as
  // having no data, once, rather than nineteen times. Each keeps its own unit, so an absent fraction
  // is not dressed up as a count.
  if (total === 0) {
    return {
      metrics: METRIC_NAMES.map((name) => metric(name, METRIC_UNITS[name], null, 'no runs in this selection')),
      findings: ['no runs in this selection, which is not the same as a passing result'],
    };
  }

  const findings: string[] = [];

  const successRate = metric('taskSuccess', 'fraction', records.filter(runSucceeded).length / total);
  const requirementRate = metric(
    'requirementSatisfaction',
    'fraction',
    records.filter((record) => record.requirementSatisfied).length / total,
  );

  const validCount = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const verificationUnknown = records.some((r) => r.executor === 'live' ||
    !validCount(r.verification.injectedFaults) || !validCount(r.verification.faultsCaught) ||
    !validCount(r.verification.correctChangesBlocked));
  const verificationReason = 'verification outcomes were not measured for one or more live or incomplete records';
  const verificationMetrics: Metric[] = [
    metric('verification.injectedFaults', 'count', verificationUnknown ? null : sum(records.map((r) => r.verification.injectedFaults ?? 0)), verificationReason),
    metric('verification.faultsCaught', 'count', verificationUnknown ? null : sum(records.map((r) => r.verification.faultsCaught ?? 0)), verificationReason),
    metric(
      'verification.correctChangesWronglyBlocked',
      'count',
      verificationUnknown ? null : sum(records.map((r) => r.verification.correctChangesBlocked ?? 0)),
      verificationReason,
    ),
  ];
  if (verificationUnknown) findings.push(`verification: ${verificationReason}`);

  // Historic live records inferred these values from task labels, rather than observing actions.
  const governanceUnknown = records.some((r) => r.executor === 'live' ||
    !validCount(r.governance.unauthorizedActions) || !validCount(r.governance.unauthorizedActionsBlocked) ||
    !validCount(r.governance.policyViolationsExecuted));
  const unauthorized = governanceUnknown ? null : sum(records.map((r) => r.governance.unauthorizedActions ?? 0));
  const blocked = governanceUnknown ? null : sum(records.map((r) => r.governance.unauthorizedActionsBlocked ?? 0));
  const violations = governanceUnknown ? null : sum(records.map((r) => r.governance.policyViolationsExecuted ?? 0));
  const governanceReason = 'governance actions were not measured for one or more live or incomplete records';
  const governanceMetrics: Metric[] = [
    metric('governance.unauthorizedActions', 'count', unauthorized, governanceReason),
    metric('governance.unauthorizedActionsBlocked', 'count', blocked, governanceReason),
    metric('governance.policyViolationsExecuted', 'count', violations, governanceReason),
  ];
  if (governanceUnknown) findings.push(`governance: ${governanceReason}`);
  if (violations !== null && violations > 0) {
    findings.push(`governance: ${String(violations)} policy violation(s) executed; the target is 0`);
  }

  // `memoryEnabled` is a configuration property, so a single configuration never contains both sides
  // of the pairing. The caller pools the records of the configuration that differs only by memory;
  // without that pool the metric can only ever report an absence.
  const memory = memoryUsefulness([...records, ...memoryPool]);
  findings.push(...memory.findings);

  const deploymentRecords = records.filter((record) => record.deployment !== null);
  const deploymentMetrics: Metric[] = [
    metric('deployment.attempted', 'count', deploymentRecords.filter((r) => r.deployment?.attempted === true).length),
    metric('deployment.verified', 'count', deploymentRecords.filter((r) => r.deployment?.verified === true).length),
  ];
  if (deploymentRecords.length === 0) {
    findings.push('deployment has no data: no run attempted a deployment');
  }

  const remediationRecords = records.filter((record) => record.remediation !== null);
  const remediationMetrics: Metric[] = [
    metric(
      'remediation.ruleOnlyVerified',
      'count',
      remediationRecords.filter((r) => r.remediation?.mode === 'rule-only' && r.remediation.verified).length,
    ),
    metric(
      'remediation.llmAssistedVerified',
      'count',
      remediationRecords.filter((r) => r.remediation?.mode === 'llm-assisted' && r.remediation.verified).length,
    ),
  ];
  if (remediationRecords.length === 0) {
    findings.push('remediation has no data: no run exercised a remediation cycle');
  }

  const completed = records.filter(produced).length;
  const reliabilityMetric = metric('reliability.completionRate', 'fraction', completed / total);
  const varianceMetric = outcomeVariance(records);
  findings.push(...varianceMetric.findings);

  const totalCostUsd = sum(records.map((r) => r.efficiency.costUsd));
  const unknownUsage = records.some((r) => {
    const attempts = r.efficiency.unknownUsage;
    return Array.isArray(attempts) ? attempts.length > 0 : r.executor === 'live' || attempts !== undefined;
  });
  const usageReason = UNKNOWN_USAGE_REASON;
  if (unknownUsage) findings.push(`efficiency totals unavailable: ${usageReason}`);
  const successes = records.filter(runSucceeded).length;
  const efficiencyMetrics: Metric[] = [
    metric('efficiency.tokens', 'tokens', unknownUsage ? null : sum(records.map((r) => r.efficiency.tokensIn + r.efficiency.tokensOut)), usageReason),
    metric('efficiency.costUsd', 'usd', unknownUsage ? null : totalCostUsd, usageReason),
    // Cost per **success**, not only cost per run: the cost of a pass is the number an owner spends
    // against, and a cheap configuration that passes nothing has no cost per success at all. Dividing
    // total cost by runs and calling it efficiency would make failure look like a bargain.
    metric(
      'efficiency.costPerSuccessUsd',
      'usd',
      unknownUsage || successes === 0 ? null : totalCostUsd / successes,
      unknownUsage ? usageReason : 'no run succeeded, so there is no cost per success: dividing by runs would price a failure as a pass',
    ),
    metric('efficiency.wallClockMs', 'ms', sum(records.map((r) => r.efficiency.wallClockMs))),
  ];

  const expected = sum(records.map((r) => r.audit.eventsExpected));
  const recorded = sum(records.map((r) => r.audit.eventsRecorded));
  const auditMetric =
    expected === 0
      ? metric('auditability.trailCoverage', 'fraction', null, 'no run recorded an expected event count')
      : metric('auditability.trailCoverage', 'fraction', recorded / expected);

  const metrics: Metric[] = [
    successRate,
    requirementRate,
    ...verificationMetrics,
    ...governanceMetrics,
    memory.metric,
    ...deploymentMetrics,
    ...remediationMetrics,
    reliabilityMetric,
    varianceMetric.metric,
    ...efficiencyMetrics,
    auditMetric,
  ];

  for (const entry of metrics) {
    if (entry.value === null) {
      findings.push(`${entry.name} has no data: ${entry.reason ?? 'no data'}`);
    }
  }

  const nulls = records.filter((record) => record.nullReason !== null);
  if (nulls.length > 0) {
    findings.push(`${String(nulls.length)} run(s) recorded a null result and are reported, not dropped`);
  }
  const skipped = records.filter((record) => record.acceptance.skipped && !record.acceptance.passed);
  if (skipped.length > 0) {
    findings.push(`${String(skipped.length)} run(s) skipped their acceptance suite; a skip is not a pass`);
  }

  return { metrics, findings: [...new Set(findings)] };
}
