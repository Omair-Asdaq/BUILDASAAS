import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { writeTaskFixture, type TaskFixtureInput } from './fixtures.js';
import { loadTasks } from './manifest.js';
import { SPLIT_ALGORITHM, computeSplit, verifySplit } from './split.js';
import type { RecordedSplit, Task } from './types.js';

const roots: string[] = [];

function corpus(fixtures: readonly TaskFixtureInput[]): Task[] {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-split-'));
  roots.push(root);
  for (const fixture of fixtures) {
    writeTaskFixture(root, fixture);
  }
  return loadTasks(root);
}

function singles(count: number): TaskFixtureInput[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `1${String(index).padStart(2, '0')}-task`,
    set: 'primary',
  }));
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the split is a deterministic function of the seed and the ids', () => {
  it('is stable for the same seed, and does not depend on the order of the tasks', () => {
    const tasks = corpus(singles(8));
    const first = computeSplit(tasks, { seed: 'seed-a', devFraction: 0.3 });
    const again = computeSplit([...tasks].reverse(), { seed: 'seed-a', devFraction: 0.3 });
    expect(again).toEqual(first);
  });

  it('assigns every task exactly once', () => {
    const tasks = corpus(singles(8));
    const split = computeSplit(tasks, { seed: 'seed-a', devFraction: 0.3 });
    expect([...split.dev, ...split.test].sort()).toEqual(tasks.map((task) => task.manifest.id).sort());
  });

  it('moves the assignment when the seed changes', () => {
    const tasks = corpus(singles(8));
    const seeds = ['s1', 's2', 's3', 's4', 's5', 's6'];
    const assignments = new Set(seeds.map((seed) => computeSplit(tasks, { seed, devFraction: 0.3 }).dev.join(',')));
    expect(assignments.size).toBeGreaterThan(1);
  });

  it('honours the requested dev fraction, clipped so both splits are non-empty', () => {
    const eight = computeSplit(corpus(singles(8)), { seed: 'x', devFraction: 0.3 });
    expect(eight.dev).toHaveLength(2);
    expect(eight.test).toHaveLength(6);

    const one = computeSplit(corpus(singles(1)), { seed: 'x', devFraction: 0.3 });
    expect(one.dev).toHaveLength(1);
    expect(one.test).toHaveLength(0);

    const two = computeSplit(corpus(singles(2)), { seed: 'x', devFraction: 0.3 });
    expect(two.dev).toHaveLength(1);
    expect(two.test).toHaveLength(1);
  });

  it('refuses a dev fraction outside (0, 1)', () => {
    const tasks = corpus(singles(4));
    for (const devFraction of [0, 1, -0.1, 1.5]) {
      expect(() => computeSplit(tasks, { seed: 'x', devFraction })).toThrow(/strictly between 0 and 1/);
    }
  });

  it('never splits a repeated-pattern pair, because a pair is one unit', () => {
    const tasks = corpus([
      ...singles(2),
      { id: '200a-pair', set: 'repeated-pattern', pairId: 'pair-1' },
      { id: '201b-pair', set: 'repeated-pattern', pairId: 'pair-1' },
    ]);
    for (const seed of ['s1', 's2', 's3', 's4', 's5']) {
      const split = computeSplit(tasks, { seed, devFraction: 0.4 });
      const members = ['200a-pair', '201b-pair'];
      const inDev = members.filter((id) => split.dev.includes(id)).length;
      expect(inDev === 0 || inDev === 2).toBe(true);
    }
  });

  it('records the algorithm it applied, so the assignment is reproducible from the file', () => {
    const split = computeSplit(corpus(singles(3)), { seed: 'x' });
    expect(split.algorithm).toBe(SPLIT_ALGORITHM);
    expect(split.seed).toBe('x');
  });
});

describe('a separate stratum never moves an existing task', () => {
  it('splits the multi-file set among itself and leaves every other assignment as it was', () => {
    const before = computeSplit(corpus(singles(20)));
    const added: TaskFixtureInput[] = Array.from({ length: 16 }, (_, index) => ({
      id: `9${String(index).padStart(2, '0')}-multi`,
      set: 'multi-file',
    }));
    const after = computeSplit(corpus([...singles(20), ...added]));

    const core = (ids: readonly string[]): string[] => ids.filter((id) => !id.endsWith('-multi'));
    expect(core(after.dev)).toEqual(before.dev);
    expect(core(after.test)).toEqual(before.test);
    // Within its own stratum, the same rule: round(0.3 × 16) = 5 dev units.
    expect(after.dev.filter((id) => id.endsWith('-multi'))).toHaveLength(5);
    expect(after.test.filter((id) => id.endsWith('-multi'))).toHaveLength(11);
  });
});

describe('a recorded split is verified, not trusted', () => {
  const tasks = corpus([
    ...singles(4),
    { id: '300a-pair', set: 'repeated-pattern', pairId: 'pair-2' },
    { id: '301b-pair', set: 'repeated-pattern', pairId: 'pair-2' },
  ]);

  it('accepts a split it computed', () => {
    const split = computeSplit(tasks, { seed: 'verify', devFraction: 0.4 });
    expect(verifySplit(split, tasks)).toEqual({ ok: true, problems: [] });
  });

  it('rejects a task that is in neither split', () => {
    const split = computeSplit(tasks, { seed: 'verify', devFraction: 0.4 });
    const broken: RecordedSplit = { ...split, dev: split.dev.slice(1) };
    const check = verifySplit(broken, tasks);
    expect(check.ok).toBe(false);
    expect(check.problems.join(' ')).toContain('in neither split');
  });

  it('rejects a dev list the algorithm would not produce', () => {
    const split = computeSplit(tasks, { seed: 'verify', devFraction: 0.4 });
    const swapped: RecordedSplit = { ...split, dev: split.test.slice(0, 1), test: [...split.test.slice(1), ...split.dev] };
    expect(verifySplit(swapped, tasks).problems.join(' ')).toContain('not what the algorithm yields');
  });

  it('rejects a pair that has been split across dev and test', () => {
    const split = computeSplit(tasks, { seed: 'verify', devFraction: 0.4 });
    const pairWasInDev = split.dev.includes('300a-pair');
    const other = pairWasInDev ? '301b-pair' : '300a-pair';
    const moving = pairWasInDev ? '300a-pair' : '301b-pair';
    const pairSplit: RecordedSplit = {
      ...split,
      dev: pairWasInDev ? split.dev.filter((id) => id !== moving).concat(other) : [...split.dev, moving],
      test: pairWasInDev ? [...split.test, moving].filter((id) => id !== other) : split.test.filter((id) => id !== moving),
    };
    expect(verifySplit(pairSplit, tasks).problems.join(' ')).toContain('split across dev and test');
  });

  it('rejects a recorded algorithm that is not the one implemented', () => {
    const split = computeSplit(tasks, { seed: 'verify' });
    expect(verifySplit({ ...split, algorithm: 'something else' }, tasks).problems.join(' ')).toContain(
      'does not match the one this harness implements',
    );
  });
});
