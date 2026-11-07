import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { computeMetrics } from '@buildasaas/benchmark/metrics';
import type { BenchmarkReport } from '@buildasaas/benchmark/reporter';
import type { BenchmarkMetrics, MetricName, TaskRunRecord } from '@buildasaas/benchmark/types';

import type { RunDetail, RunIndexEntry } from '../shared/ipc.js';

const RESULTS = 'results.json';
const SUMMARY = 'summary.json';
const PARTIAL = 'results.partial.jsonl';

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function parseRecords(path: string): TaskRunRecord[] {
  if (path.endsWith('.jsonl')) {
    const records: TaskRunRecord[] = [];
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim() === '') {
        continue;
      }
      records.push(JSON.parse(line) as TaskRunRecord);
    }
    return records;
  }
  const value = readJson(path);
  return Array.isArray(value) ? (value as TaskRunRecord[]) : [];
}

function parseReport(path: string | null): BenchmarkReport | null {
  if (path === null || !existsSync(path)) {
    return null;
  }
  const value = readJson(path);
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  return value as BenchmarkReport;
}

function metricOf(metrics: BenchmarkMetrics, name: MetricName): number | null {
  return metrics.metrics.find((metric) => metric.name === name)?.value ?? null;
}

function reportMetrics(report: BenchmarkReport | null, records: TaskRunRecord[]): BenchmarkMetrics | null {
  if (records.length > 0) {
    return computeMetrics(records);
  }
  return report?.configurations[0]?.overall ?? null;
}

function generatedAtOf(path: string, report: BenchmarkReport | null): string {
  if (report?.generatedAt !== undefined) {
    return report.generatedAt;
  }
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function indexOf(dir: string, resultsRoot: string): RunIndexEntry | null {
  const resultsPath = existsSync(join(dir, RESULTS))
    ? join(dir, RESULTS)
    : existsSync(join(dir, PARTIAL))
      ? join(dir, PARTIAL)
      : null;
  const summaryPath = existsSync(join(dir, SUMMARY)) ? join(dir, SUMMARY) : null;
  if (resultsPath === null && summaryPath === null) {
    return null;
  }
  const relativePath = relative(resultsRoot, dir).split('\\').join('/') || '.';
  try {
    const report = parseReport(summaryPath);
    const records = resultsPath === null ? [] : parseRecords(resultsPath);
    const metrics = reportMetrics(report, records);
    const runCount =
      records.length > 0
        ? records.length
        : (report?.configurations.reduce((total, config) => total + config.runs, 0) ?? 0);
    let partialError: string | null = null;
    if (resultsPath?.endsWith('.jsonl') === true) {
      partialError = 'partial results: the run may have been interrupted';
    }
    return {
      id: relativePath,
      relativePath,
      resultsPath,
      summaryPath,
      generatedAt: generatedAtOf(resultsPath ?? summaryPath ?? dir, report),
      executor: report?.executor ?? records[0]?.executor ?? null,
      split: report?.split ?? records[0]?.split ?? null,
      runCount,
      successRate: metrics === null ? null : metricOf(metrics, 'taskSuccess'),
      costUsd: metrics === null ? null : metricOf(metrics, 'efficiency.costUsd'),
      tokens: metrics === null ? null : metricOf(metrics, 'efficiency.tokens'),
      agentSteps: metrics === null ? null : metricOf(metrics, 'agent.steps'),
      toolErrors: metrics === null ? null : metricOf(metrics, 'agent.toolErrors'),
      failures:
        report?.failures.length ??
        records.filter((record) => !record.requirementSatisfied).length,
      error: partialError,
    };
  } catch (error) {
    return {
      id: relativePath,
      relativePath,
      resultsPath,
      summaryPath,
      generatedAt: null,
      executor: null,
      split: null,
      runCount: 0,
      successRate: null,
      costUsd: null,
      tokens: null,
      agentSteps: null,
      toolErrors: null,
      failures: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Every direct child of `.out` (and one level below) that carries a results or summary file. */
export function scanRuns(resultsRoot: string): RunIndexEntry[] {
  if (!existsSync(resultsRoot)) {
    return [];
  }
  const found: RunIndexEntry[] = [];
  const visit = (dir: string, depth: number): void => {
    const entry = indexOf(dir, resultsRoot);
    if (entry !== null) {
      found.push(entry);
    }
    if (depth >= 1) {
      return;
    }
    let children: string[] = [];
    try {
      children = readdirSync(dir, { withFileTypes: true })
        .filter((child) => child.isDirectory())
        .map((child) => join(dir, child.name))
        .sort();
    } catch {
      return;
    }
    for (const child of children) {
      visit(child, depth + 1);
    }
  };
  visit(resultsRoot, 0);
  return found.sort((left, right) => {
    const a = left.generatedAt ?? '';
    const b = right.generatedAt ?? '';
    return a < b ? 1 : a > b ? -1 : left.id.localeCompare(right.id);
  });
}

export function loadRun(resultsPath: string | null, summaryPath?: string): RunDetail {
  const dir = resultsPath === null ? null : dirname(resultsPath);
  const resolvedSummary =
    summaryPath ?? (dir !== null && existsSync(join(dir, SUMMARY)) ? join(dir, SUMMARY) : null);
  if (resultsPath === null && resolvedSummary === null) {
    throw new Error('no results or summary file to read');
  }
  const report = parseReport(resolvedSummary);
  if (resultsPath === null && report === null) {
    throw new Error(`no readable summary at ${resolvedSummary ?? 'the selected folder'}`);
  }
  const records = resultsPath === null ? [] : parseRecords(resultsPath);
  const metrics = reportMetrics(report, records);
  const kindDir = dir ?? (resolvedSummary === null ? null : dirname(resolvedSummary));
  if (kindDir === null) {
    throw new Error('no readable result folder');
  }
  const index = indexOf(kindDir, kindDir) ?? {
    id: '.',
    relativePath: '.',
    resultsPath,
    summaryPath: resolvedSummary,
    generatedAt: generatedAtOf(resultsPath ?? resolvedSummary ?? kindDir, report),
    executor: report?.executor ?? null,
    split: report?.split ?? null,
    runCount: records.length,
    successRate: null,
    costUsd: null,
    tokens: null,
    agentSteps: null,
    toolErrors: null,
    failures: 0,
    error: null,
  };
  return {
    ...index,
    id: index.relativePath,
    resultsPath,
    summaryPath: resolvedSummary ?? index.summaryPath,
    runCount: records.length || index.runCount,
    successRate: metrics === null ? index.successRate : metricOf(metrics, 'taskSuccess'),
    costUsd: metrics === null ? index.costUsd : metricOf(metrics, 'efficiency.costUsd'),
    tokens: metrics === null ? index.tokens : metricOf(metrics, 'efficiency.tokens'),
    agentSteps: metrics === null ? index.agentSteps : metricOf(metrics, 'agent.steps'),
    toolErrors: metrics === null ? index.toolErrors : metricOf(metrics, 'agent.toolErrors'),
    failures: report?.failures.length ?? records.filter((record) => !record.requirementSatisfied).length,
    report,
    records,
    readAt: new Date().toISOString(),
  };
}
