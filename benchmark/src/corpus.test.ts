import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { checksumManifest, verifyChecksums } from './checksums.js';
import { corpusOfSet, corpusRoot, parseCorpus } from './corpus.js';
import { record } from './fixtures.js';
import { authoriseRun, writeFreezeMarker } from './freeze.js';
import { heldoutHardShortfalls, lintCorpus } from './lint.js';
import { TaskFormatError, loadTasks } from './manifest.js';
import { computeSplit, HELDOUT_SPLIT_ALGORITHM, verifySplit } from './split.js';
import { TrainingGuardError, assertNoTestFeedback } from './training.js';
import { HELDOUT_SETS } from './types.js';

/** The package root, so both shipped corpora are loaded exactly as the CLI loads them. */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const HELDOUT_ROOT = corpusRoot(BENCHMARK_ROOT, 'heldout');
const roots: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-corpus-'));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the held-out corpus', () => {
  it('loads its 32 tasks from heldout/tasks, 20 standard and 12 hard', () => {
    const tasks = loadTasks(HELDOUT_ROOT, 'heldout');
    expect(tasks).toHaveLength(32);
    expect(tasks.filter((task) => task.manifest.set === 'heldout-standard')).toHaveLength(20);
    expect(tasks.filter((task) => task.manifest.set === 'heldout-hard')).toHaveLength(12);
  });

  it('keeps each corpus to its own sets: a held-out task filed under tasks/ is refused, and the reverse', () => {
    const benchmark = scratch();
    cpSync(join(HELDOUT_ROOT, 'tasks', 'heldout-hard'), join(benchmark, 'tasks', 'heldout-hard'), {
      recursive: true,
    });
    expect(() => loadTasks(benchmark)).toThrow(TaskFormatError);
    expect(() => loadTasks(benchmark)).toThrow(/heldout-hard is a set of the heldout corpus, not of the benchmark corpus/);

    const heldout = scratch();
    cpSync(join(BENCHMARK_ROOT, 'tasks', 'primary'), join(heldout, 'tasks', 'primary'), { recursive: true });
    expect(() => loadTasks(heldout, 'heldout')).toThrow(/primary is a set of the benchmark corpus, not of the heldout corpus/);
  });

  it('lints clean at its planned sizes, and each corpus’s lint counts only its own sets', () => {
    const heldout = lintCorpus(HELDOUT_ROOT, { corpus: 'heldout' });
    expect(heldout.problems).toEqual([]);
    expect(heldout.sets.map((entry) => [entry.set, entry.present, entry.planned])).toEqual([
      ['heldout-standard', 20, 20],
      ['heldout-hard', 12, 12],
    ]);
    expect(lintCorpus(BENCHMARK_ROOT).sets.map((entry) => entry.set)).not.toContain('heldout-hard');
  });

  it('holds every hard task to the hard set’s rule, and names each way a task falls short of it', () => {
    const hard = loadTasks(HELDOUT_ROOT, 'heldout').filter((task) => task.manifest.set === 'heldout-hard');
    expect(hard).toHaveLength(12);
    for (const task of hard) {
      expect(heldoutHardShortfalls(task.dir, join(task.dir, task.manifest.snapshot))).toEqual([]);
    }
    // h24's snapshot with no reference beside it and its README removed: both shortfalls are named.
    const dir = scratch();
    cpSync(join(HELDOUT_ROOT, 'tasks', 'heldout-hard', 'h24-order-event-upcasting', 'snapshot'), join(dir, 'snapshot'), {
      recursive: true,
    });
    rmSync(join(dir, 'snapshot', 'README.md'));
    expect(heldoutHardShortfalls(dir, join(dir, 'snapshot'))).toEqual([
      expect.stringMatching(/the reference changes or adds 0 source file\(s\); the rule asks for at least 5/),
      expect.stringMatching(/no rule document at its root/),
    ]);
  });

  it('has no dev split: every task is test, whatever the seed', () => {
    const tasks = loadTasks(HELDOUT_ROOT, 'heldout');
    const split = computeSplit(tasks);
    expect(split.dev).toEqual([]);
    expect(split.test).toEqual(tasks.map((task) => task.manifest.id).sort());
    expect(split.algorithm).toBe(HELDOUT_SPLIT_ALGORITHM);
    expect(verifySplit(split, tasks).ok).toBe(true);
    expect(verifySplit({ ...split, dev: [split.test[0] ?? ''], test: split.test.slice(1) }, tasks).ok).toBe(false);
  });

  it('refuses a split over tasks of both corpora', () => {
    const mixed = [...loadTasks(BENCHMARK_ROOT), ...loadTasks(HELDOUT_ROOT, 'heldout')];
    expect(() => computeSplit(mixed)).toThrow(/one corpus/);
  });

  it('freezes in its own directory, so a held-out run needs the held-out freeze and not the final run’s', () => {
    const root = scratch();
    const tasks = loadTasks(HELDOUT_ROOT, 'heldout');
    const split = computeSplit(tasks);
    const checksums = checksumManifest(tasks, split);
    expect(verifyChecksums(checksums, tasks, split).ok).toBe(true);
    const request = { splitName: 'test' as const, repeats: 3, confirmed: true, benchmarkRoot: root, checksums };
    expect(authoriseRun(request).authorised).toBe(false);
    expect(authoriseRun(request).reasons.join('; ')).toMatch(/no freeze marker/);
    writeFreezeMarker(root, checksums, '2026-10-20T00:00:00.000Z');
    expect(authoriseRun(request).authorised).toBe(true);
    // The final run's marker covers the benchmark corpus's checksums, never these.
    expect(authoriseRun({ ...request, benchmarkRoot: BENCHMARK_ROOT }).authorised).toBe(false);
  });

  it('is refused by the training guard by its set, even in a record that says it is dev', () => {
    const split = { seed: 's', devFraction: 0.3, algorithm: 'a', dev: ['h01'], test: [] };
    for (const set of HELDOUT_SETS) {
      expect(() => assertNoTestFeedback([record({ taskId: 'h01', taskSet: set, split: 'dev' })], split)).toThrow(
        TrainingGuardError,
      );
    }
    expect(() => assertNoTestFeedback([record({ taskId: 'h01', taskSet: 'primary', split: 'dev' })], split)).not.toThrow();
  });
});

describe('corpus names', () => {
  it('parses --corpus, defaulting to the benchmark’s own and refusing an unknown name', () => {
    expect(parseCorpus(undefined)).toBe('benchmark');
    expect(parseCorpus('heldout')).toBe('heldout');
    expect(parseCorpus('held-out')).toBeNull();
    expect(corpusOfSet('heldout-hard')).toBe('heldout');
    expect(corpusOfSet('multi-file')).toBe('benchmark');
  });
});
