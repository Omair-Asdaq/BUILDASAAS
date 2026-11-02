import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import {
  CALIBRATION_ALGORITHM,
  CALIBRATION_DIR,
  CalibrationCorpusError,
  calibrationRoot,
  calibrationSplit,
  loadCalibrationTasks,
  runCalibration,
  type CalibrationOptions,
} from './calibration.js';
import { resolveConfiguration } from './configurations.js';
import type { Executor } from './executors.js';
import { record, writeTaskFixture } from './fixtures.js';
import { createPassRecorder, runAttemptHooks } from './pass-accounting.js';
import { readPassLedger } from './pass-budget.js';

const roots: string[] = [];

function corpus(): string {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-calibration-'));
  roots.push(root);
  writeTaskFixture(join(root, CALIBRATION_DIR), { id: '000-calibration-fixture', set: 'primary' });
  return root;
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CONFIGURATION_A = resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] });

/** The executor every case starts from: the run the calibration task is there to make possible. */
function passing(): Executor {
  return (input) =>
    Promise.resolve(
      record({
        taskId: input.task.manifest.id,
        configuration: 'A',
        repeat: input.repeat,
        requirementSatisfied: true,
        acceptance: { passed: true, skipped: false, detail: 'fixture acceptance: passed' },
      }),
    );
}

function failing(): Executor {
  return (input) =>
    Promise.resolve(
      record({
        taskId: input.task.manifest.id,
        configuration: 'A',
        repeat: input.repeat,
        outcome: 'failed',
        requirementSatisfied: false,
        nullReason: 'the coder returned no files',
      }),
    );
}

function options(root: string, overrides: Partial<CalibrationOptions> = {}): CalibrationOptions {
  return {
    benchmarkRoot: root,
    tasks: loadCalibrationTasks(root),
    configuration: CONFIGURATION_A,
    executor: passing(),
    executorLabel: 'calibration-test',
    outDir: join(root, 'out'),
    now: () => '2026-10-11T00:00:00.000Z',
    ...overrides,
  };
}

describe('the calibration corpus', () => {
  it('lives in its own corner and not under tasks/, so no split can see it', () => {
    const root = corpus();
    expect(calibrationRoot(root)).toBe(join(root, CALIBRATION_DIR));
    expect(existsSync(join(root, 'tasks'))).toBe(false);
    expect(loadCalibrationTasks(root).map((task) => task.manifest.id)).toEqual(['000-calibration-fixture']);
  });

  it('is refused by name when it is missing, never skipped', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-calibration-none-'));
    roots.push(root);
    expect(() => loadCalibrationTasks(root)).toThrow(CalibrationCorpusError);
    expect(() => loadCalibrationTasks(root)).toThrow(/calibration/);
  });

  it('puts every task on the dev side, and holds nothing out', () => {
    const split = calibrationSplit(loadCalibrationTasks(corpus()));
    expect(split.dev).toEqual(['000-calibration-fixture']);
    expect(split.test).toEqual([]);
    expect(split.algorithm).toBe(CALIBRATION_ALGORITHM);
  });
});

describe('a calibration run', () => {
  it('reports a pass when the run satisfies its acceptance, and writes the record with it', async () => {
    const root = corpus();
    const result = await runCalibration(options(root));

    expect(result.passed).toBe(true);
    expect(result.verdict).toContain('PASSED');
    expect(result.records).toHaveLength(1);
    const written = JSON.parse(readFileSync(result.resultsPath, 'utf8')) as readonly {
      acceptance: { passed: boolean; detail: string | null };
    }[];
    expect(written[0]?.acceptance.detail).toBe('fixture acceptance: passed');
  });

  it('scores the task even though its id belongs to no recorded split', async () => {
    const root = corpus();
    const result = await runCalibration(
      options(root, {
        scorer: () => Promise.resolve({ passed: true, skipped: false, detail: 'fixture acceptance: passed' }),
      }),
    );

    expect(result.records[0]?.taskId).toBe('000-calibration-fixture');
    expect(result.records[0]?.requirementSatisfied).toBe(true);
  });

  it('names the run and its reason when there is no pass', async () => {
    const root = corpus();
    const result = await runCalibration(options(root, { executor: failing() }));

    expect(result.passed).toBe(false);
    expect(result.verdict).toContain('NO PASS');
    expect(result.verdict).toContain('the coder returned no files');
  });

  it('records a live attempt per run, and closes it with the usage the run reported', async () => {
    const root = corpus();
    const ledgerPath = join(root, 'live-pass.json');
    const result = await runCalibration(options(root, {
      executor: (input) =>
        Promise.resolve({
          ...record({ taskId: input.task.manifest.id, configuration: 'A', repeat: input.repeat }),
          efficiency: { tokensIn: 10, tokensOut: 5, reasoningTokens: null, costUsd: 0.03, wallClockMs: 1, unknownUsage: [] },
        }),
      ...runAttemptHooks(createPassRecorder(ledgerPath)),
    }));

    expect(result.records).toHaveLength(1);
    expect(readPassLedger(ledgerPath)).toEqual({ spentUsd: 0.03, runs: 1, unknownUsage: false });
    expect(readPassLedger(ledgerPath)).not.toHaveProperty('openAttempts');
  });

  it('prefers the run’s own reason over an acceptance report it never reached', async () => {
    const root = corpus();
    const result = await runCalibration(
      options(root, {
        executor: (input) =>
          Promise.resolve(
            record({
              taskId: input.task.manifest.id,
              configuration: 'A',
              repeat: input.repeat,
              outcome: 'failed',
              requirementSatisfied: false,
              nullReason: 'the planner returned an empty plan',
              acceptance: { passed: false, skipped: true, detail: null },
            }),
          ),
      }),
    );

    expect(result.verdict).toContain('the planner returned an empty plan');
    expect(result.report.failures[0]?.reason).toBe('the planner returned an empty plan');
  });

  it('says that nothing was recorded rather than reporting a pass when no task ran', async () => {
    const root = corpus();
    const result = await runCalibration(options(root, { tasks: [] }));
    expect(result.passed).toBe(false);
    expect(result.verdict).toContain('no run was recorded');
  });
});
