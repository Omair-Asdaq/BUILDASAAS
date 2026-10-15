import { describe, expect, it } from 'vitest';
import { EvalHarness, citesSource, nonEmptyOutput } from './index.js';
import type { EvalCase, Judge } from './index.js';

const CASES: EvalCase[] = [
  { id: 'c1', agent: 'researcher', input: 'q1', expected: 'answer' },
  { id: 'c2', agent: 'researcher', input: 'q2', expected: 'answer' },
  { id: 'c3', agent: 'researcher', input: 'q3', expected: 'answer' },
];

describe('eval harness', () => {
  it('runs deterministic checks on every case', async () => {
    const harness = new EvalHarness([nonEmptyOutput, citesSource]);
    const report = await harness.run(CASES, {
      produce: (input) => Promise.resolve(`${input} cited at https://example.com`),
      sampleRate: 0,
    });
    expect(report.summary.total).toBe(3);
    expect(report.summary.passed).toBe(3);
    expect(report.summary.judged).toBe(0);
    expect(report.results[0]?.checks.map((check) => check.name)).toEqual([
      'output.nonEmpty',
      'output.citesSource',
    ]);
  });

  it('flags cases that fail a check', async () => {
    const harness = new EvalHarness([citesSource]);
    const report = await harness.run(CASES, { produce: () => Promise.resolve('uncited'), sampleRate: 0 });
    expect(report.summary.passed).toBe(0);
    expect(report.summary.passRate).toBe(0);
  });

  it('requires a real URL or a locator-bearing citation, not a bare digit', async () => {
    const harness = new EvalHarness([citesSource]);
    const cited = await harness.run(CASES, { produce: () => Promise.resolve('per the spec [2]'), sampleRate: 0 });
    expect(cited.summary.passed).toBe(3);

    const bareDigit = await harness.run(CASES, { produce: () => Promise.resolve('there are 3 items'), sampleRate: 0 });
    expect(bareDigit.summary.passed).toBe(0);
  });

  it('fails closed on an empty check list', () => {
    expect(() => new EvalHarness([])).toThrow(/at least one deterministic check/);
  });

  it('rejects a sampleRate outside [0,1]', async () => {
    const harness = new EvalHarness([nonEmptyOutput]);
    await expect(
      harness.run(CASES, { produce: () => Promise.resolve('x'), sampleRate: 1.5 }),
    ).rejects.toThrow(/sampleRate/);
    await expect(
      harness.run(CASES, { produce: () => Promise.resolve('x'), sampleRate: -0.1 }),
    ).rejects.toThrow(/sampleRate/);
  });

  it('only samples the expensive judge', async () => {
    let calls = 0;
    const judge: Judge = {
      score: () => {
        calls += 1;
        return Promise.resolve(0.8);
      },
    };
    const harness = new EvalHarness();

    const all = await harness.run(CASES, { produce: () => Promise.resolve('x'), judge, sampleRate: 1 });
    expect(all.summary.judged).toBe(3);
    expect(all.summary.averageJudgeScore).toBeCloseTo(0.8);
    expect(calls).toBe(3);

    calls = 0;
    const none = await harness.run(CASES, { produce: () => Promise.resolve('x'), judge, sampleRate: 0 });
    expect(none.summary.judged).toBe(0);
    expect(calls).toBe(0);
  });
});
