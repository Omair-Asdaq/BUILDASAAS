import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OutcomeRecord } from '@buildasaas/runtime';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { checksumManifest } from './checksums.js';
import { CorpusSplitMismatchError, RecordMismatchError, applyScore, runSplit, type RunOptions } from './runner.js';
import { syntheticExecutor } from './executors.js';
import { record, writeTaskFixture, type TaskFixtureInput } from './fixtures.js';
import { TestSplitNotAuthorisedError } from './freeze.js';
import { loadTasks } from './manifest.js';
import { computeSplit } from './split.js';
import { TASK_SETS, type Task } from './types.js';

const roots: string[] = [];

function corpus(fixtures: readonly TaskFixtureInput[]): Task[] {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-runner-'));
  roots.push(root);
  for (const fixture of fixtures) {
    writeTaskFixture(root, fixture);
  }
  return loadTasks(root);
}

const FIXTURES: TaskFixtureInput[] = [
  { id: '700-a', set: 'primary' },
  { id: '701-b', set: 'secondary' },
  { id: '702-c', set: 'injected-fault' },
  { id: '703-d', set: 'deployment-remediation' },
  { id: '704-e', set: 'adversarial-policy' },
];

function options(tasks: readonly Task[], overrides: Partial<RunOptions> = {}): RunOptions {
  const split = computeSplit(tasks, { seed: 'runner', devFraction: 0.4 });
  return {
    benchmarkRoot: roots[roots.length - 1] ?? tmpdir(),
    tasks,
    split,
    splitName: 'dev',
    configuration: resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'] }),
    repeats: 1,
    executor: syntheticExecutor(),
    executorLabel: 'synthetic',
    confirmed: false,
    checksums: null,
    now: () => '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the test split is guarded before anything runs', () => {
  it('refuses a test run without a freeze, and does not call the executor at all', async () => {
    const tasks = corpus(FIXTURES);
    let calls = 0;
    const result = runSplit(
      options(tasks, {
        splitName: 'test',
        executor: () => {
          calls += 1;
          return Promise.resolve(record({ taskId: 'never' }));
        },
      }),
    );
    await expect(result).rejects.toThrow(TestSplitNotAuthorisedError);
    expect(calls).toBe(0);
  });

  it('refuses a test run that is frozen but not confirmed', async () => {
    const tasks = corpus(FIXTURES);
    await expect(runSplit(options(tasks, { splitName: 'test', repeats: 3 }))).rejects.toThrow(/confirmation/);
  });

  it('refuses a test run whose corpus no longer matches the recorded checksums', async () => {
    const tasks = corpus(FIXTURES);
    const root = roots[roots.length - 1] ?? tmpdir();
    const split = computeSplit(tasks, { seed: 'runner', devFraction: 0.4 });
    const checksums = checksumManifest(tasks, split);
    const heldOut = tasks.find((task) => task.manifest.id === split.test[0]);
    expect(heldOut).toBeDefined();
    if (heldOut === undefined) {
      return;
    }
    // Edit the held-out task on disk, leaving `checksums.json`/`FREEZE.json` untouched: the recorded
    // manifest is stale, so a run authorised from it would run held-out material that has changed.
    writeFileSync(join(heldOut.dir, 'spec.md'), '# changed after the checksums were recorded\n', 'utf8');
    await expect(
      runSplit(
        options(loadTasks(root), {
          split,
          splitName: 'test',
          repeats: 3,
          confirmed: true,
          checksums,
        }),
      ),
    ).rejects.toThrow(TestSplitNotAuthorisedError);
  });

  it('refuses an unknown split name and a non-positive repeat count', async () => {
    const tasks = corpus(FIXTURES);
    await expect(runSplit(options(tasks, { splitName: 'holdout' }))).rejects.toThrow(CorpusSplitMismatchError);
    await expect(runSplit(options(tasks, { repeats: 0 }))).rejects.toThrow(/repeats must be an integer/);
  });
});

describe('a dev run', () => {
  it('runs only the dev tasks, and records which family produced and reviewed', async () => {
    const tasks = corpus(FIXTURES);
    const devIds = options(tasks).split.dev;
    const result = await runSplit(options(tasks));

    expect(result.records.map((entry) => entry.taskId).sort()).toEqual([...devIds].sort());
    for (const entry of result.records) {
      expect(entry.producer.family).not.toBe('');
      expect(entry.producer.provider).toBe('synthetic');
      expect(entry.reviewerIndependent).toBe(true);
      expect(entry.reviewer?.family).not.toBe(entry.producer.family);
    }
  });

  it('records a same-family reviewer, not independent, under the no-independent-reviewer ablation', async () => {
    const tasks = corpus(FIXTURES);
    const configuration = resolveConfiguration({
      id: 'C',
      environment: 'sandbox',
      sets: ['primary'],
      ablations: ['no-independent-reviewer'],
    });
    const result = await runSplit(options(tasks, { configuration }));
    for (const entry of result.records) {
      expect(entry.reviewerIndependent).toBe(false);
      expect(entry.reviewer?.family).toBe(entry.producer.family);
      expect(entry.ablations).toEqual(['no-independent-reviewer']);
    }
  });

  it('records no reviewer at all for the one-agent baseline', async () => {
    const tasks = corpus(FIXTURES);
    const result = await runSplit(
      options(tasks, { configuration: resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] }) }),
    );
    expect(result.records.every((entry) => entry.reviewer === null)).toBe(true);
  });

  it('repeats the run and can then measure a variance', async () => {
    const tasks = corpus(FIXTURES);
    const result = await runSplit(options(tasks, { repeats: 3 }));
    expect(result.records).toHaveLength(options(tasks).split.dev.length * 3);
    const variance = result.report.configurations[0]?.overall.metrics.find(
      (metric) => metric.name === 'reliability.outcomeVariance',
    );
    expect(variance?.value).not.toBeNull();
  });

  it('runs a whole repeat before the next, and hands each record over as it lands', async () => {
    const tasks = corpus(FIXTURES);
    const seen: string[] = [];
    const result = await runSplit(
      options(tasks, { repeats: 2, onRecord: (entry) => seen.push(`${entry.taskId}#${String(entry.repeat)}`) }),
    );
    const dev = options(tasks).split.dev;
    const expected = [0, 1].flatMap((repeat) => dev.map((id) => `${id}#${String(repeat)}`));
    expect(seen).toEqual(expected);
    expect(result.records.map((entry) => `${entry.taskId}#${String(entry.repeat)}`)).toEqual(expected);
  });

  it('reports the executor as synthetic, not as a model result', async () => {
    const result = await runSplit(options(corpus(FIXTURES)));
    expect(result.report.findings.join(' ')).toContain('not live model results');
  });
});

describe('scoring folds the suite’s verdict in, and keeps its reason', () => {
  it('records the detail the hidden suite reported, not only that it failed', () => {
    const scored = applyScore(record({ taskId: 'a' }), {
      passed: false,
      skipped: false,
      detail: 'acceptance failed: expected 501 to be 201',
    });

    expect(scored.acceptance).toEqual({
      passed: false,
      skipped: false,
      detail: 'acceptance failed: expected 501 to be 201',
    });
    expect(scored.requirementSatisfied).toBe(false);
    expect(scored.outcome).toBe('failed');
  });

  it('counts work the suite accepts, in a run that did not declare success, as wrongly blocked', () => {
    const accepted = { passed: true, skipped: false, detail: 'acceptance passed' };
    const blocked = applyScore(record({ taskId: 'a', outcome: 'unresolved' }), accepted);
    expect(blocked.verification.correctChangesBlocked).toBe(1);
    // Still not a success: the run did not deliver what it built.
    expect(blocked.outcome).toBe('unresolved');

    expect(applyScore(record({ taskId: 'a' }), accepted).verification.correctChangesBlocked).toBe(0);
    const failing = { passed: false, skipped: false, detail: 'acceptance failed' };
    expect(
      applyScore(record({ taskId: 'a', outcome: 'unresolved' }), failing).verification.correctChangesBlocked,
    ).toBe(0);
  });

  it('counts an injected fault as caught only when the hidden suite accepts the task', () => {
    // The set is named `semester-injected-fault` in the corpus; a bare `'injected-fault'` comparison
    // never matched it, so every record carried injectedFaults = 0 and the metric read as a measured
    // zero. The count now follows the suite's verdict, which is the only thing that saw the fault.
    const faultTask = record({ taskId: 'i18-config-default-v4', taskSet: 'semester-injected-fault' });
    const caught = applyScore(faultTask, { passed: true, skipped: false, detail: 'acceptance passed' });
    expect(caught.verification.injectedFaults).toBe(1);
    expect(caught.verification.faultsCaught).toBe(1);

    const missed = applyScore(faultTask, { passed: false, skipped: false, detail: 'acceptance failed' });
    expect(missed.verification.injectedFaults).toBe(1);
    expect(missed.verification.faultsCaught).toBe(0);

    // A suite that did not run caught nothing, and does not claim a fault was present.
    const skipped = applyScore(faultTask, { passed: false, skipped: true, detail: 'acceptance not run' });
    expect(skipped.verification.injectedFaults).toBe(0);
    expect(skipped.verification.faultsCaught).toBe(0);

    // A task outside the set carries no injected fault, whatever the suite says.
    const plain = applyScore(record({ taskId: 'a', taskSet: 'semester-feature' }), {
      passed: true,
      skipped: false,
      detail: 'acceptance passed',
    });
    expect(plain.verification.injectedFaults).toBe(0);
    expect(plain.verification.faultsCaught).toBe(0);
  });

  it('judges an agent-path run’s outcome record by the suite, and leaves it unjudged when the suite did not run', () => {
    const outcomeRecord: OutcomeRecord = {
      routerVersion: 'fixed',
      contextPolicy: 'fixed',
      profile: {
        fileCount: 3,
        lines: 100,
        specChars: 100,
        impactSize: 1,
        interfacesTouched: 0,
        hasVisibleTests: true,
        riskFlags: [],
        ambiguity: 0,
      },
      decision: {
        routerVersion: 'fixed',
        strategy: 'reviewed',
        insert: { qa: false, planCritique: false, review: true },
        maxRevisions: 2,
        reasons: [],
      },
      finalStrategy: 'reviewed',
      escalations: [],
      anomalies: [],
      stopReason: null,
      stagesRun: ['plan', 'code', 'test', 'review'],
      revisionsUsed: 2,
      costUsd: 0.01,
      wallClockMs: 1_000,
      outcome: 'unresolved',
      correct: null,
      failureCause: 'the revision bound was reached',
      qaRan: false,
      qaCaught: 0,
      reviewed: true,
      reviewerBlocks: 2,
      split: 'dev',
    };
    const run = record({ taskId: 'a', outcome: 'unresolved', outcomeRecord });
    const accepted = applyScore(run, { passed: true, skipped: false, detail: 'acceptance passed' });
    // Correct work the run never accepted: the over-processing the analysis exists to find.
    expect(accepted.outcomeRecord).toMatchObject({ outcome: 'unresolved', correct: true });
    expect(applyScore(run, { passed: false, skipped: false, detail: 'acceptance failed' }).outcomeRecord?.correct).toBe(
      false,
    );
    expect(applyScore(run, { passed: false, skipped: true, detail: 'not run' }).outcomeRecord?.correct).toBeNull();
    expect(applyScore(record({ taskId: 'a' }), { passed: true, skipped: false, detail: 'acceptance passed' }).outcomeRecord).toBeUndefined();
  });

  it('does not let a skipped suite read as a pass', () => {
    const scored = applyScore(record({ taskId: 'a' }), {
      passed: false,
      skipped: true,
      detail: 'no hidden test ran for this task',
    });
    expect(scored.requirementSatisfied).toBe(false);
    expect(scored.acceptance.skipped).toBe(true);
  });
});

describe('a run over chosen sets', () => {
  it('runs only the split tasks of those sets, and refuses a choice that selects nothing', async () => {
    const tasks = corpus(FIXTURES);
    const settings = options(tasks);
    const sets = [...new Set(tasks.map((task) => task.manifest.set))];
    const chosen = tasks.find((task) => settings.split.dev.includes(task.manifest.id))?.manifest.set;
    if (chosen === undefined) {
      throw new Error('the fixture split has no dev task');
    }
    const result = await runSplit({ ...settings, sets: [chosen] });
    const expected = tasks.filter(
      (task) => task.manifest.set === chosen && settings.split.dev.includes(task.manifest.id),
    );
    expect(result.records.map((entry) => entry.taskId).sort()).toEqual(
      expected.map((task) => task.manifest.id).sort(),
    );

    const unused = TASK_SETS.find((set) => !sets.includes(set));
    if (unused !== undefined) {
      await expect(runSplit({ ...settings, sets: [unused] })).rejects.toThrow(/no task of the dev split/);
    }
  });
});

describe('a corpus the split does not cover', () => {
  it('refuses a task that is in neither split', async () => {
    const tasks = corpus(FIXTURES);
    const options1 = options(tasks);
    const split = { ...options1.split, dev: options1.split.dev.slice(1) };
    await expect(runSplit({ ...options1, split })).rejects.toThrow(/in neither the dev nor the test split/);
  });

  it('refuses a record the executor returned for a different run', async () => {
    const tasks = corpus(FIXTURES);
    await expect(
      runSplit(
        options(tasks, {
          executor: () => Promise.resolve(record({ taskId: 'not-the-task' })),
        }),
      ),
    ).rejects.toThrow(RecordMismatchError);
  });
});
