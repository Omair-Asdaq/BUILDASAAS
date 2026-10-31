import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { computeMetrics, UNKNOWN_USAGE_REASON } from './metrics.js';
import { RUN_STAGES } from './types.js';
import type {
  BenchmarkMetrics,
  ConfigurationId,
  MetricName,
  MetricUnit,
  SplitName,
  StageWallClock,
  TaskRunRecord,
} from './types.js';

/** One metric, summarised over the repeats of a configuration: a mean and a range, plus how many ran. */
export interface Series {
  metric: MetricName;
  unit: MetricUnit;
  /** How many repeats contributed a value. A metric absent from every repeat has 0. */
  repeats: number;
  mean: number | null;
  min: number | null;
  max: number | null;
}

export interface ConfigurationReport {
  configuration: ConfigurationId;
  ablations: readonly string[];
  runs: number;
  repeats: readonly number[];
  /** Over every record of the configuration, repeats pooled. */
  overall: BenchmarkMetrics;
  /** Over the repeats, so a range says how stable the number is. */
  series: readonly Series[];
  /**
   * Wall-clock per stage over the records of this configuration, or `null` for a stage no record ran.
   * Summed rather than averaged: the question it answers is where the configuration's time went, and
   * for a run that failed, which stage it was in.
   */
  stageWallClockMs: StageWallClock;
  findings: readonly string[];
}

/** One run that did not satisfy its acceptance, with the reason that run gave. */
export interface RunFailure {
  taskId: string;
  configuration: ConfigurationId;
  ablations: readonly string[];
  repeat: number;
  reason: string;
}

export interface BenchmarkReport {
  split: SplitName;
  seed: string;
  /** Which executor produced the records. Anything but `live` is not a model result. */
  executor: string;
  generatedAt: string;
  configurations: readonly ConfigurationReport[];
  findings: readonly string[];
  /**
   * Every run whose requirement was not satisfied, in the order it ran. A rate says how many; this
   * says which, and why — the difference between "0 of 3 passed" and knowing which expectation failed.
   */
  failures: readonly RunFailure[];
}

export interface ReportMeta {
  split: SplitName;
  seed: string;
  executor: string;
  generatedAt: string;
}

function groupKey(record: TaskRunRecord): string {
  return `${record.configuration}|${[...record.ablations].sort().join('+')}`;
}

/**
 * The key of the group this one is paired with for memory: the same configuration and the same
 * ablations **except** `no-memory`. Two groups with the same memory key differ only by memory, which
 * is exactly the pairing `memory.usefulnessDelta` measures. Anything else (a different configuration,
 * or another ablation) differs by more than memory and must not be pooled.
 */
function memoryKey(key: string): string {
  const [configuration = '', ablations = ''] = key.split('|');
  const kept = (ablations === '' ? [] : ablations.split('+')).filter((ablation) => ablation !== 'no-memory');
  return `${configuration}|${kept.join('+')}`;
}

/** The records of every other group that differs from `key` only by memory. */
function memoryCounterparts(
  key: string,
  groups: ReadonlyMap<string, readonly TaskRunRecord[]>,
): TaskRunRecord[] {
  const own = memoryKey(key);
  const pool: TaskRunRecord[] = [];
  for (const [otherKey, records] of groups) {
    if (otherKey !== key && memoryKey(otherKey) === own) {
      pool.push(...records);
    }
  }
  return pool;
}

function summarizeSeries(perRepeat: readonly BenchmarkMetrics[]): Series[] {
  const names = perRepeat.flatMap((metrics) => metrics.metrics.map((metric) => metric));
  const byName = new Map<MetricName, { unit: MetricUnit; values: number[]; incomplete: boolean }>();
  for (const metric of names) {
    const entry = byName.get(metric.name) ?? { unit: metric.unit, values: [], incomplete: false };
    if (metric.reason === UNKNOWN_USAGE_REASON) entry.incomplete = true;
    if (metric.value !== null) {
      entry.values.push(metric.value);
    }
    byName.set(metric.name, entry);
  }
  return [...byName.entries()]
    .map(([metric, entry]) => ({
      metric,
      unit: entry.unit,
      repeats: entry.values.length,
      mean: entry.incomplete || entry.values.length === 0 ? null : entry.values.reduce((a, b) => a + b, 0) / entry.values.length,
      min: entry.incomplete || entry.values.length === 0 ? null : Math.min(...entry.values),
      max: entry.incomplete || entry.values.length === 0 ? null : Math.max(...entry.values),
    }))
    .sort((a, b) => (a.metric < b.metric ? -1 : a.metric > b.metric ? 1 : 0));
}

/**
 * Wall-clock per stage over a group of records. A stage no record ran is `null` and not `0`, so "the
 * check never ran" cannot be read as "the check was instant".
 */
export function summarizeStages(records: readonly TaskRunRecord[]): StageWallClock {
  const result: Record<string, number | null> = {};
  for (const stage of RUN_STAGES) {
    const values = records
      .map((record) => record.stageWallClockMs[stage])
      .filter((value): value is number => value !== null);
    result[stage] = values.length === 0 ? null : values.reduce((total, value) => total + value, 0);
  }
  return result as StageWallClock;
}

/**
 * Machine-readable results plus a summary with means and ranges.
 *
 * Two rules are enforced here rather than remembered:
 *   - a metric absent from every repeat is reported as `null` with `repeats: 0`, never as a zero;
 *   - anything other than a live executor is named in the findings, so a synthetic run cannot be read
 *     as a result.
 */
export function summarize(records: readonly TaskRunRecord[], meta: ReportMeta): BenchmarkReport {
  const groups = new Map<string, TaskRunRecord[]>();
  for (const record of records) {
    const key = groupKey(record);
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }

  const configurations: ConfigurationReport[] = [];
  for (const [key, group] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [configuration = 'A', ablations = ''] = key.split('|');
    const repeats = [...new Set(group.map((record) => record.repeat))].sort((a, b) => a - b);
    // `memoryEnabled` is fixed per configuration, so the memory pairing only exists across the two
    // configurations that differ by the `no-memory` ablation. Pool those records so the metric can
    // compute; the counterpart's matching repeat is used for the per-repeat series.
    const memoryPool = memoryCounterparts(key, groups);
    const perRepeat = repeats.map((repeat) =>
      computeMetrics(
        group.filter((record) => record.repeat === repeat),
        memoryPool.filter((record) => record.repeat === repeat),
      ),
    );
    const overall = computeMetrics(group, memoryPool);
    const findings = new Set<string>(overall.findings);
    for (const metrics of perRepeat) {
      for (const finding of metrics.findings) {
        findings.add(finding);
      }
    }
    configurations.push({
      configuration: configuration as ConfigurationId,
      ablations: ablations === '' ? [] : ablations.split('+'),
      runs: group.length,
      repeats,
      overall,
      series: summarizeSeries(perRepeat),
      stageWallClockMs: summarizeStages(group),
      findings: [...findings],
    });
  }

  const findings = new Set<string>();
  for (const configuration of configurations) {
    for (const finding of configuration.findings) {
      findings.add(`${configuration.configuration}: ${finding}`);
    }
  }
  if (meta.executor !== 'live') {
    findings.add(
      `the "${meta.executor}" executor produced these records; they are not live model results and no ` +
        'model answered',
    );
  }
  if (records.length === 0) {
    findings.add('no records: the selection is empty, which is not the same as a passing result');
  }

  const failures: RunFailure[] = records
    .filter((record) => !record.requirementSatisfied)
    .map((record) => ({
      taskId: record.taskId,
      configuration: record.configuration,
      ablations: record.ablations,
      repeat: record.repeat,
      // The run's own null reason first: a run that produced no result never reached the hidden suite,
      // so what it said about itself is more specific than an absent acceptance report.
      reason:
        record.nullReason ??
        record.acceptance.detail ??
        'the run recorded neither a reason nor an acceptance report',
    }));

  return {
    split: meta.split,
    seed: meta.seed,
    executor: meta.executor,
    generatedAt: meta.generatedAt,
    configurations,
    findings: [...findings],
    failures,
  };
}

export interface WrittenReports {
  resultsPath: string;
  summaryPath: string;
}

/** The machine-readable results and the summary, as two files. */
export function writeReports(
  outDir: string,
  records: readonly TaskRunRecord[],
  report: BenchmarkReport,
): WrittenReports {
  mkdirSync(outDir, { recursive: true });
  const resultsPath = join(outDir, 'results.json');
  const summaryPath = join(outDir, 'summary.json');
  writeFileSync(resultsPath, `${JSON.stringify(records, null, 2)}\n`, 'utf8');
  writeFileSync(summaryPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return { resultsPath, summaryPath };
}

/** A one-screen rendering, in the style of the other gates: what ran, and what was absent. */
export function renderReport(report: BenchmarkReport): string {
  const lines: string[] = [];
  lines.push(`benchmark ${report.split} split, seed ${report.seed}, executor ${report.executor}`);
  for (const configuration of report.configurations) {
    const ablations = configuration.ablations.length === 0 ? '' : ` + ${configuration.ablations.join(' + ')}`;
    lines.push(
      `  ${configuration.configuration}${ablations}: ${String(configuration.runs)} run(s) over ` +
        `${String(configuration.repeats.length)} repeat(s)`,
    );
    // Before the metrics: for a run that stopped, the stage it stopped in is the first thing a reader
    // needs, and a metric list never answers it.
    lines.push(
      `    stage ms: ${RUN_STAGES.map(
        (stage) =>
          `${stage} ${configuration.stageWallClockMs[stage] === null ? 'did not run' : String(configuration.stageWallClockMs[stage])}`,
      ).join(', ')}`,
    );
    for (const series of configuration.series) {
      const value =
        series.mean === null
          ? 'no data'
          : `${series.mean.toFixed(4)} (min ${String(series.min)}, max ${String(series.max)}, n=${String(series.repeats)})`;
      lines.push(`    ${series.metric}: ${value}`);
    }
  }
  if (report.failures.length > 0) {
    lines.push('  runs that did not satisfy their acceptance:');
    for (const failure of report.failures) {
      const ablations = failure.ablations.length === 0 ? '' : ` + ${failure.ablations.join(' + ')}`;
      lines.push(
        `    ${failure.taskId} / ${failure.configuration}${ablations} / repeat ` +
          `${String(failure.repeat)}: ${failure.reason}`,
      );
    }
  }
  if (report.findings.length > 0) {
    lines.push('  findings:');
    for (const finding of report.findings) {
      lines.push(`    - ${finding}`);
    }
  }
  return lines.join('\n');
}
