import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { record } from './fixtures.js';
import { renderReport, summarize, writeReports } from './reporter.js';
import type { TaskRunRecord } from './types.js';

const roots: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-reporter-'));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const META = { split: 'dev' as const, seed: 'report-seed', executor: 'synthetic', generatedAt: '2026-01-01T00:00:00.000Z' };

function twoRepeats(): TaskRunRecord[] {
  return [
    record({ taskId: 'a', repeat: 0 }),
    record({ taskId: 'b', repeat: 0, outcome: 'failed' }),
    record({ taskId: 'a', repeat: 1 }),
    record({ taskId: 'b', repeat: 1 }),
  ];
}

describe('a run that did not satisfy its acceptance', () => {
  it('is named with the reason it gave, not only counted', () => {
    const report = summarize(
      [
        record({ taskId: 'ok' }),
        record({
          taskId: 'bad',
          requirementSatisfied: false,
          acceptance: { passed: false, skipped: false, detail: 'acceptance failed: expected 4 to be 3' },
        }),
        record({
          taskId: 'worse',
          outcome: 'failed',
          requirementSatisfied: false,
          nullReason: 'the coder returned no JSON object',
        }),
      ],
      META,
    );

    expect(report.failures.map((failure) => failure.taskId)).toEqual(['bad', 'worse']);
    expect(report.failures[0]?.reason).toBe('acceptance failed: expected 4 to be 3');
    // The run's own null reason wins: it never reached the suite, so it is the more specific one.
    expect(report.failures[1]?.reason).toBe('the coder returned no JSON object');
    expect(renderReport(report)).toContain('acceptance failed: expected 4 to be 3');
  });

  it('says so when a failing run recorded no reason at all', () => {
    const report = summarize(
      [record({ taskId: 'silent', requirementSatisfied: false, acceptance: { passed: false, skipped: true, detail: null } })],
      META,
    );
    expect(report.failures[0]?.reason).toBe('the run recorded neither a reason nor an acceptance report');
  });
});

describe('the summary', () => {
  it('does not hide an incomplete repeat behind a complete cost mean', () => {
    const base = record({ taskId: 'a', executor: 'live' });
    const complete = { ...base, repeat: 0, efficiency: { ...base.efficiency, unknownUsage: [] } };
    const incomplete = { ...base, repeat: 1, efficiency: { ...base.efficiency, unknownUsage: [{
      provider: 'openai' as const, model: 'fixture', estimatedTokens: 10, estimatedUsd: null,
      latencyMs: 1, promptVersion: null,
    }] } };
    const report = summarize([complete, incomplete], META);
    const cost = report.configurations[0]?.series.find((series) => series.metric === 'efficiency.costUsd');
    expect(cost?.mean).toBeNull();
    expect(cost?.min).toBeNull();
    expect(cost?.max).toBeNull();
    expect(report.configurations[0]?.findings.join(' ')).toMatch(/unknown usage/i);
  });

  it('groups by configuration and reports a mean and a range over the repeats', () => {
    const report = summarize(twoRepeats(), META);
    expect(report.configurations).toHaveLength(1);
    const configuration = report.configurations[0];
    expect(configuration?.configuration).toBe('C');
    expect(configuration?.runs).toBe(4);
    expect(configuration?.repeats).toEqual([0, 1]);

    const success = configuration?.series.find((series) => series.metric === 'taskSuccess');
    expect(success?.repeats).toBe(2);
    expect(success?.mean).toBe(0.75);
    expect(success?.min).toBe(0.5);
    expect(success?.max).toBe(1);
  });

  it('pools the repeats in the overall metrics', () => {
    const report = summarize(twoRepeats(), META);
    const success = report.configurations[0]?.overall.metrics.find((metric) => metric.name === 'taskSuccess');
    expect(success?.value).toBe(0.75);
  });

  it('keeps configurations apart', () => {
    const report = summarize(
      [...twoRepeats(), record({ taskId: 'a', configuration: 'A', reviewer: null, reviewerIndependent: false })],
      META,
    );
    expect(report.configurations.map((configuration) => configuration.configuration)).toEqual(['A', 'C']);
  });

  it('reports a metric absent from every repeat as zero repeats and no value', () => {
    const report = summarize([record({ taskId: 'a' })], META);
    const memory = report.configurations[0]?.series.find((series) => series.metric === 'memory.usefulnessDelta');
    expect(memory?.repeats).toBe(0);
    expect(memory?.mean).toBeNull();
  });

  it('computes memory.usefulnessDelta by pooling the two configurations that differ only by memory', () => {
    // `memoryEnabled` is a configuration property, so a single configuration can never contain both
    // sides of the pairing. The memory-on and the `no-memory` groups are pooled for this one metric.
    const report = summarize(
      [
        record({ taskId: 'a', configuration: 'C', memoryEnabled: true }),
        record({
          taskId: 'b',
          configuration: 'C',
          memoryEnabled: true,
          outcome: 'failed',
          requirementSatisfied: false,
          acceptance: { passed: false, skipped: false, detail: null },
        }),
        record({
          taskId: 'a',
          configuration: 'C',
          ablations: ['no-memory'],
          memoryEnabled: false,
          outcome: 'failed',
          requirementSatisfied: false,
          acceptance: { passed: false, skipped: false, detail: null },
        }),
        record({
          taskId: 'b',
          configuration: 'C',
          ablations: ['no-memory'],
          memoryEnabled: false,
          outcome: 'failed',
          requirementSatisfied: false,
          acceptance: { passed: false, skipped: false, detail: null },
        }),
      ],
      META,
    );

    const withMemory = report.configurations.find(
      (configuration) => configuration.configuration === 'C' && configuration.ablations.length === 0,
    );
    const memory = withMemory?.overall.metrics.find((metric) => metric.name === 'memory.usefulnessDelta');
    // On memory `a` succeeds and `b` fails; off memory both fail. One task helped, none hurt → 0.5.
    expect(memory?.value).toBeCloseTo(0.5, 10);
  });

  it('names the executor in the findings unless it was live', () => {
    expect(summarize([record({ taskId: 'a' })], META).findings.join(' ')).toContain('not live model results');
    const live = summarize([record({ taskId: 'a' })], { ...META, executor: 'live' });
    expect(live.findings.join(' ')).not.toContain('not live model results');
  });

  it('reports an empty selection as a finding, not as a pass', () => {
    const report = summarize([], META);
    expect(report.configurations).toHaveLength(0);
    expect(report.findings.join(' ')).toContain('the selection is empty');
  });

  it('prefixes each configuration finding with the configuration', () => {
    const report = summarize([record({ taskId: 'a' })], META);
    expect(report.findings.some((finding) => finding.startsWith('C: deployment has no data'))).toBe(true);
  });
});

describe('the rendered report and the written files', () => {
  it('renders the configuration, its series and its findings', () => {
    const text = renderReport(summarize(twoRepeats(), META));
    expect(text).toContain('benchmark dev split');
    expect(text).toContain('taskSuccess');
    expect(text).toContain('findings:');
  });

  it('writes machine-readable results and a summary', () => {
    const records = twoRepeats();
    const report = summarize(records, META);
    const out = join(scratch(), 'nested', 'out');
    const written = writeReports(out, records, report);

    expect(existsSync(written.resultsPath)).toBe(true);
    expect(existsSync(written.summaryPath)).toBe(true);
    const results = JSON.parse(readFileSync(written.resultsPath, 'utf8')) as TaskRunRecord[];
    expect(results).toHaveLength(4);
    const summary = JSON.parse(readFileSync(written.summaryPath, 'utf8')) as { seed: string };
    expect(summary.seed).toBe('report-seed');
  });
});
