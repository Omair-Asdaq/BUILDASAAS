import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { loadRun, scanRuns } from './runs.js';

const roots: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-studio-runs-'));
  roots.push(dir);
  return dir;
}

const report = {
  split: 'dev',
  seed: 'seed',
  executor: 'live',
  generatedAt: '2026-10-26T12:00:00.000Z',
  configurations: [
    {
      configuration: 'A',
      ablations: [],
      runs: 1,
      repeats: [0],
      overall: {
        metrics: [
          { name: 'taskSuccess', unit: 'fraction', value: 0.5, reason: null },
          { name: 'efficiency.costUsd', unit: 'usd', value: 0.12, reason: null },
          { name: 'efficiency.tokens', unit: 'tokens', value: 1200, reason: null },
        ],
        findings: [],
      },
      series: [],
      stageWallClockMs: { plan: 10, code: 20, test: null, review: null },
      findings: [],
    },
  ],
  findings: [],
  failures: [
    {
      taskId: 'task-2',
      configuration: 'A',
      ablations: [],
      repeat: 0,
      reason: 'hidden suite failed',
    },
  ],
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('results scanner', () => {
  it('reads a summary and exposes its metrics', () => {
    const root = tempDir();
    const run = join(root, 'run-a');
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'summary.json'), JSON.stringify(report));
    const entries = scanRuns(root);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe('run-a');
    expect(entries[0]?.runCount).toBe(1);
    expect(entries[0]?.successRate).toBe(0.5);
    expect(entries[0]?.costUsd).toBe(0.12);
    expect(entries[0]?.failures).toBe(1);
    expect(entries[0]?.error).toBeNull();
  });

  it('keeps a malformed result visible instead of dropping it', () => {
    const root = tempDir();
    mkdirSync(join(root, 'broken'), { recursive: true });
    mkdirSync(join(root, 'good'), { recursive: true });
    writeFileSync(join(root, 'broken', 'results.json'), '{ not json');
    writeFileSync(join(root, 'good', 'summary.json'), JSON.stringify(report));
    const entries = scanRuns(root);
    expect(entries).toHaveLength(2);
    const broken = entries.find((entry) => entry.id === 'broken');
    expect(broken?.error).toMatch(/JSON|Unexpected|position/i);
    expect(entries.find((entry) => entry.id === 'good')?.error).toBeNull();
  });

  it('returns an empty list for a missing results folder', () => {
    expect(scanRuns(join(tempDir(), 'missing'))).toEqual([]);
  });

  it('loads a summary-only run with the summary metrics and no raw records', () => {
    const root = tempDir();
    const run = join(root, 'summary-only');
    mkdirSync(run, { recursive: true });
    const summaryPath = join(run, 'summary.json');
    writeFileSync(summaryPath, JSON.stringify(report));
    const detail = loadRun(null, summaryPath);
    expect(detail.resultsPath).toBeNull();
    expect(detail.records).toEqual([]);
    expect(detail.report?.generatedAt).toBe(report.generatedAt);
    expect(detail.successRate).toBe(0.5);
    expect(detail.failures).toBe(1);
  });

  it('loads a run detail from an empty records file and its summary', () => {
    const root = tempDir();
    const run = join(root, 'run-a');
    mkdirSync(run, { recursive: true });
    const resultsPath = join(run, 'results.json');
    const summaryPath = join(run, 'summary.json');
    writeFileSync(resultsPath, '[]');
    writeFileSync(summaryPath, JSON.stringify(report));
    const detail = loadRun(resultsPath, summaryPath);
    expect(detail.report?.generatedAt).toBe(report.generatedAt);
    expect(detail.records).toEqual([]);
    expect(detail.successRate).toBe(0.5);
    expect(detail.failures).toBe(1);
    expect(detail.readAt).not.toBe('');
  });
});
