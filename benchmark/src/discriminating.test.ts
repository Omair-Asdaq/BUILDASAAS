import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { writeTaskFixture } from './fixtures.js';
import { classifySuiteRun, pristineScoreDirFor, runDiscrimination, writeScoreRoot } from './discriminating.js';
import type { SuiteRequest, SuiteRunResult, SuiteRunner } from './discriminating.js';
import { loadTasks } from './manifest.js';

const dirs: string[] = [];

function corpusRoot(prefix = 'buildasaas-discriminating-'): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(root);
  return root;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A result the local runner could have produced, stated by hand. */
function result(overrides: Partial<SuiteRunResult> = {}): SuiteRunResult {
  return { exitCode: 1, timedOut: false, stdout: '', stderr: '', report: null, infrastructure: null, ...overrides };
}

const PASSING = result({
  exitCode: 0,
  report: { numTotalTests: 3, numFailedTests: 0, success: true },
});
const FAILING_ASSERTION = result({
  report: {
    numTotalTests: 3,
    numFailedTests: 2,
    testResults: [{ assertionResults: [{ status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2'] }] }],
  },
});
const MISSING_MODULE = result({
  report: {
    numTotalTests: 0,
    numFailedTests: 0,
    testResults: [{ status: 'failed', message: "Failed to load url ../snapshot/src/thing.js. Does the file exist?" }],
  },
});

/** A runner that answers from a table keyed by task id, and records what it was asked to run. */
function scriptedRunner(answers: Readonly<Record<string, SuiteRunResult>>): { runner: SuiteRunner; runs: string[] } {
  const runs: string[] = [];
  return {
    runs,
    runner: {
      label: 'scripted',
      run: ({ task, scoreDir }: SuiteRequest): Promise<SuiteRunResult> => {
        runs.push(`${task.manifest.id}${scoreDir.endsWith('-reference') ? ':reference' : ''}`);
        return Promise.resolve(answers[task.manifest.id] ?? FAILING_ASSERTION);
      },
    },
  };
}

describe('the discriminating-corpus gate classifies a suite by what the pristine snapshot did', () => {
  it('calls a suite that passes on the pristine snapshot non-discriminating', () => {
    const classified = classifySuiteRun(PASSING);
    expect(classified.verdict).toBe('non-discriminating');
    expect(classified.collected).toBe(3);
    expect(classified.detail).toContain('PASSES over the unmodified snapshot');
  });

  it('calls a failed assertion discriminating', () => {
    const classified = classifySuiteRun(FAILING_ASSERTION);
    expect(classified.verdict).toBe('discriminating');
    expect(classified.failureKind).toBe('assertion');
    expect(classified.detail).toContain('expected 1 to be 2');
  });

  it('calls a suite whose module the snapshot does not ship discriminating', () => {
    const classified = classifySuiteRun(MISSING_MODULE);
    expect(classified.verdict).toBe('discriminating');
    expect(classified.failureKind).toBe('load');
  });

  it('never reads a timeout, a spawn failure or an unrecognised crash as a pass of the gate', () => {
    const timedOut = classifySuiteRun({ ...FAILING_ASSERTION, timedOut: true });
    const spawnFailed = classifySuiteRun({ ...FAILING_ASSERTION, infrastructure: 'the suite could not be started: ENOENT' });
    const crashing = classifySuiteRun(result({ exitCode: 1, report: { numTotalTests: 0, numFailedTests: 0 }, stderr: 'boom' }));

    expect(timedOut.verdict).toBe('unmeasurable');
    expect(spawnFailed.verdict).toBe('unmeasurable');
    expect(crashing.verdict).toBe('unmeasurable');
    expect(crashing.detail).toContain('not evidence about the suite');
  });

  it('reports a timeout as a timeout even when the runner also reported infrastructure noise', () => {
    // The local runner sets both on a timed-out spawn; the timeout branch must win, or the gate's own
    // ceiling firing would be misreported as the machine's problem.
    const classified = classifySuiteRun({
      ...FAILING_ASSERTION,
      timedOut: true,
      infrastructure: 'the suite process produced no report and no exit status',
    });
    expect(classified.verdict).toBe('unmeasurable');
    expect(classified.detail).toContain('did not finish inside the gate’s timeout');
  });
});

describe('the discriminating-corpus gate over a corpus', () => {
  it('refuses a corpus in which one suite passes on its pristine snapshot', async () => {
    const root = corpusRoot();
    writeTaskFixture(root, { id: 'good', set: 'primary' });
    writeTaskFixture(root, { id: 'broken', set: 'secondary' });
    const { runner } = scriptedRunner({ good: FAILING_ASSERTION, broken: PASSING });
    const report = await runDiscrimination({ tasks: loadTasks(root), scoreRoot: join(root, '.out'), runner });

    expect(report.ok).toBe(false);
    expect(report.nonDiscriminating).toEqual(['broken']);
    expect(report.unmeasurable).toEqual([]);
    expect(report.rows.map((row) => row.taskId).sort()).toEqual(['broken', 'good']);
  });

  it('runs a task’s shipped reference a second time, and reports a suite nothing can satisfy', async () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'referenced', set: 'primary' });
    mkdirSync(join(dir, 'reference', 'src'), { recursive: true });
    writeFileSync(join(dir, 'reference', 'src', 'value.ts'), 'export const value = 1;\n', 'utf8');
    const tasks = loadTasks(root);
    // The suite fails whichever copy runs, which is what "no implementation can satisfy it" looks like.
    const alwaysFails: SuiteRunner = { label: 'scripted', run: () => Promise.resolve(FAILING_ASSERTION) };
    const failing = await runDiscrimination({ tasks, scoreRoot: join(root, '.out'), runner: alwaysFails });
    expect(failing.rows[0]?.referencePasses).toBe(false);
    expect(failing.unreachable).toEqual(['referenced']);
    expect(failing.ok).toBe(false);

    const seen: string[] = [];
    const passing: SuiteRunner = {
      label: 'scripted',
      run: ({ scoreDir }: SuiteRequest) => {
        seen.push(scoreDir.endsWith('-reference') ? 'reference' : 'pristine');
        return Promise.resolve(scoreDir.endsWith('-reference') ? PASSING : FAILING_ASSERTION);
      },
    };
    const report = await runDiscrimination({ tasks, scoreRoot: join(root, '.out'), runner: passing });
    expect(report.rows[0]?.referencePasses).toBe(true);
    expect(report.unreachable).toEqual([]);
    expect(report.ok).toBe(true);
    // Both copies are run, in their own roots: the pristine verdict is never read from the reference run.
    expect(report.rows[0]?.verdict).toBe('discriminating');
    expect(seen).toEqual(['pristine', 'reference']);
  });

  it('does not call an unmeasurable reference run unreachable', async () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'ref-timeout', set: 'primary' });
    mkdirSync(join(dir, 'reference', 'src'), { recursive: true });
    writeFileSync(join(dir, 'reference', 'src', 'value.ts'), 'export const value = 1;\n', 'utf8');
    const tasks = loadTasks(root);
    // The pristine run discriminates, but the reference run could not be measured (a timeout). That is
    // a fact about this machine, not "no run can satisfy the suite".
    const runner: SuiteRunner = {
      label: 'scripted',
      run: ({ scoreDir }: SuiteRequest) =>
        Promise.resolve(
          scoreDir.endsWith('-reference')
            ? result({ timedOut: true, infrastructure: 'the suite process produced no report and no exit status' })
            : FAILING_ASSERTION,
        ),
    };
    const report = await runDiscrimination({ tasks, scoreRoot: join(root, '.out'), runner });

    expect(report.rows[0]?.referencePasses).toBeNull();
    expect(report.unreachable).toEqual([]);
    expect(report.unmeasurable).toEqual(['ref-timeout']);
    expect(report.ok).toBe(false);
  });

  it('reports a timed-out visible suite as incomplete', async () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'visible-timeout', set: 'primary' });
    writeFileSync(join(dir, 'snapshot', 'src', 'value.test.ts'), 'fixture', 'utf8');
    const runner: SuiteRunner = {
      label: 'scripted',
      run: ({ scoreDir }: SuiteRequest) => Promise.resolve(scoreDir.endsWith('-visible')
        ? result({ timedOut: true }) : FAILING_ASSERTION),
    };
    const report = await runDiscrimination({ tasks: loadTasks(root), scoreRoot: join(root, '.out'), runner });
    expect(report.rows[0]?.visiblePasses).toBeNull();
    expect(report.unmeasurable).toEqual(['visible-timeout']);
    expect(report.ok).toBe(false);
  });

  it('does not report a gate that ran nothing as passing', async () => {
    const root = corpusRoot();
    const runner: SuiteRunner = { label: 'none', run: () => Promise.resolve(FAILING_ASSERTION) };
    const report = await runDiscrimination({ tasks: [], scoreRoot: join(root, '.out'), runner });
    expect(report.rows).toEqual([]);
    // `every` over no rows is vacuously true; an empty run measured nothing, so the gate has not passed.
    expect(report.ok).toBe(false);
  });
});

describe('the pristine score root', () => {
  it('reproduces the task layout without copying the snapshot’s neighbours into it', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'layout', set: 'primary' });
    writeFileSync(join(dir, 'spec.md'), '# the brief is not part of the layout\n', 'utf8');
    mkdirSync(join(dir, 'reference', 'src'), { recursive: true });
    writeFileSync(join(dir, 'reference', 'src', 'value.ts'), 'export const value = 2;\n', 'utf8');
    const task = loadTasks(root)[0];
    if (task === undefined) {
      throw new Error('the fixture corpus did not load');
    }
    const before = readFileSync(join(dir, 'snapshot', 'src', 'value.ts'), 'utf8');
    const scoreDir = pristineScoreDirFor(join(root, '.out'), 'layout');

    writeScoreRoot({ task, sourceDir: join(dir, task.manifest.snapshot), scoreDir });

    expect(readFileSync(join(scoreDir, 'snapshot', 'src', 'value.ts'), 'utf8')).toBe(before);
    expect(readFileSync(join(scoreDir, 'acceptance', 'main.acceptance.ts'), 'utf8')).toBe(
      readFileSync(join(dir, 'acceptance', 'main.acceptance.ts'), 'utf8'),
    );
    // Neither the brief nor the reference is part of the layout a suite is scored in.
    expect(readFileSync(join(scoreDir, 'snapshot', 'src', 'value.ts'), 'utf8')).not.toContain('value = 2');
    expect(readFileSync(join(dir, 'snapshot', 'src', 'value.ts'), 'utf8')).toBe(before);
  });

  it('builds a fresh root each time, so a suite’s own artifacts cannot be read as pristine', () => {
    const root = corpusRoot();
    const dir = writeTaskFixture(root, { id: 'leftovers', set: 'primary' });
    const task = loadTasks(root)[0];
    if (task === undefined) {
      throw new Error('the fixture corpus did not load');
    }
    const scoreDir = pristineScoreDirFor(join(root, '.out'), 'leftovers');
    writeScoreRoot({ task, sourceDir: join(dir, task.manifest.snapshot), scoreDir });
    writeFileSync(join(scoreDir, 'snapshot', 'report.json'), '{"env":{}}\n', 'utf8');

    writeScoreRoot({ task, sourceDir: join(dir, task.manifest.snapshot), scoreDir });
    let survived = true;
    try {
      readFileSync(join(scoreDir, 'snapshot', 'report.json'), 'utf8');
    } catch {
      survived = false;
    }
    expect(survived).toBe(false);
  });
});
