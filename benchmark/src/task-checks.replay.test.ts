import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ACCEPTANCE_IMAGE, PYTHON_ACCEPTANCE_IMAGE } from './images.js';
import { loadTask } from './manifest.js';
import { checksFor } from './task-checks.js';
import type { TaskRunRecord, TaskSet } from './types.js';

const BENCHMARK_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(BENCHMARK_ROOT, '..');
const ERRATA = join(
  REPO_ROOT,
  'docs',
  'evidence',
  'semester-2026-11-25',
  'DEV-HARNESS-ERRATA-2026-11-26.json',
);
const TASKS_ROOT = join(BENCHMARK_ROOT, 'semester', 'tasks');

interface ErrataEntry {
  taskId: string;
  category: string;
  originalOutcome: string;
  acceptance: string;
  endToEnd: string;
  independentReviewRan: boolean;
  trace: string;
}

interface Errata {
  sourceRevision: string;
  sources: { path: string; sha256: string }[];
  acceptancePassesBlockedByHarness: ErrataEntry[];
  remainingUnresolvedFinalAcceptanceFailures: number;
  benchmarkExecution: string;
}

const SET_OF_CATEGORY: Readonly<Record<string, TaskSet>> = {
  'semester-python-bugfix': 'semester-python-bugfix',
  'semester-research': 'semester-research',
};

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function readRecords(path: string): TaskRunRecord[] {
  if (!existsSync(path)) {
    return [];
  }
  const text = readFileSync(path, 'utf8').trim();
  if (text === '') {
    return [];
  }
  if (text.startsWith('[')) {
    return JSON.parse(text) as TaskRunRecord[];
  }
  return text.split(/\r?\n/).map((line) => JSON.parse(line) as TaskRunRecord);
}

const errataAvailable = existsSync(ERRATA);
const errata = errataAvailable ? (JSON.parse(readFileSync(ERRATA, 'utf8')) as Errata) : null;

/**
 * A representative replay of the seven candidates the development campaign recorded as acceptance
 * passes blocked by the harness. Nothing here is upgraded: the recorded results stay exactly as they
 * are, and the replay runs only the during-run check each task would now receive, against the
 * workspace that run left behind.
 */
describe.skipIf(errata === null || errata.acceptancePassesBlockedByHarness.length !== 7)(
  'the seven blocked candidates replay through the task-aware check plan',
  () => {
    const entries = errata?.acceptancePassesBlockedByHarness ?? [];
    const hasPython = spawnSync('python', ['--version'], { encoding: 'utf8' }).status === 0;

    it('hashes the recorded sources, so the baseline compared against is the one on disk', () => {
      for (const source of errata?.sources ?? []) {
        const path = join(REPO_ROOT, source.path);
        if (!existsSync(path)) {
          continue;
        }
        expect(sha256File(path), source.path).toBe(source.sha256);
      }
    });

    it('records all seven as unresolved with a passing hidden suite and a blocked correct change', () => {
      const records = [
        ...readRecords(join(REPO_ROOT, 'benchmark/results/dev-campaign-deepseek-restart-2026-11-26/results.partial.jsonl')),
        ...readRecords(join(REPO_ROOT, 'benchmark/results/dev-campaign-deepseek-resume-2026-11-26/results.json')),
      ];
      for (const entry of entries) {
        const matching = records.filter((record) => record.taskId === entry.taskId && record.configuration === 'D');
        expect(matching.length, entry.taskId).toBeGreaterThan(0);
        const blocked = matching.find(
          (record) =>
            record.outcome === entry.originalOutcome &&
            record.acceptance.passed === (entry.acceptance === 'passed') &&
            record.requirementSatisfied,
        );
        expect(blocked, `${entry.taskId}: no recorded run matches the errata`).toBeDefined();
        expect(blocked?.verification.correctChangesBlocked, entry.taskId).toBe(1);
        // The harness blocked a correct change; this test does not turn that into an end-to-end pass.
        expect(entry.endToEnd).toBe('unverified');
        expect(entry.independentReviewRan).toBe(false);
      }
      expect(errata?.benchmarkExecution).toContain('paused');
    });

    for (const entry of entries) {
      const set = SET_OF_CATEGORY[entry.category];
      const taskAvailable = set !== undefined && existsSync(join(TASKS_ROOT, set, entry.taskId));
      const workspace = join(REPO_ROOT, dirname(entry.trace), 'workspace');
      const runsPython = set === 'semester-python-bugfix';
      const runnable = taskAvailable && existsSync(workspace) && (!runsPython || hasPython);

      it.skipIf(!runnable)(`${entry.taskId}: the new check passes the recorded workspace`, () => {
        const task = loadTask(join(TASKS_ROOT, set as TaskSet, entry.taskId), set as TaskSet);
        const plan = checksFor(task, {
          typescript: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
          pythonImage: PYTHON_ACCEPTANCE_IMAGE,
          researchImage: ACCEPTANCE_IMAGE,
        });
        expect(plan).toHaveLength(1);
        for (const check of plan) {
          const result = spawnSync(check.command[0] ?? '', [...check.command.slice(1)], {
            cwd: workspace,
            encoding: 'utf8',
          });
          expect(result.status, `${entry.taskId} ${check.name}: ${result.stderr}`).toBe(0);
          expect(`${result.stdout}${result.stderr}`.trim(), entry.taskId).not.toBe('');
        }
      });
    }

    it('names a task for every errata entry and never a duplicate', () => {
      expect(new Set(entries.map((entry: ErrataEntry) => entry.taskId)).size).toBe(7);
    });
  },
);
