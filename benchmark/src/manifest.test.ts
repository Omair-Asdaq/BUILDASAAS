import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { writeTaskFixture } from './fixtures.js';
import { TaskFormatError, loadTasks } from './manifest.js';
import { BENCHMARK_SETS } from './types.js';

/** The package root, so the shipped corpus is loaded exactly as the CLI loads it. */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const roots: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-manifest-'));
  roots.push(dir);
  return dir;
}

/** Read a task's manifest back, change one field, write it again. */
function patchManifest(taskDir: string, patch: Readonly<Record<string, unknown>>): void {
  const path = join(taskDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...manifest, ...patch }, null, 2)}\n`, 'utf8');
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the shipped corpus', () => {
  it('loads, with the seed corpus still marked and the authored tasks marked as authored', () => {
    const tasks = loadTasks(BENCHMARK_ROOT);
    expect(tasks.length).toBeGreaterThanOrEqual(6);
    for (const set of BENCHMARK_SETS) {
      expect(tasks.filter((task) => task.manifest.set === set).length).toBeGreaterThan(0);
    }
    // `seed` marks the hand-written task the harness shipped with, never "everything on disk". The
    // corpus has since been authored past the seed set, so the old blanket claim — every task is a
    // seed — was only ever true while the seed corpus was the whole of the corpus. The manifests are
    // right; the claim was the wrong one. What must hold is that the flag still tells the two apart.
    const seeds = tasks.filter((task) => task.manifest.seed).map((task) => task.manifest.id);
    expect(seeds.length).toBeGreaterThan(0);
    expect(seeds.length).toBeLessThan(tasks.length);
  });

  it('gives every task hidden acceptance tests, a source, a licence and a content hash', () => {
    for (const task of loadTasks(BENCHMARK_ROOT)) {
      expect(task.manifest.acceptance.length).toBeGreaterThan(0);
      expect(task.manifest.provenance.source).not.toBe('');
      expect(task.manifest.provenance.license).not.toBe('');
      expect(task.hash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('is discovered from the tree, not from a declared list', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '010-a', set: 'primary' });
    writeTaskFixture(root, { id: '011-b', set: 'secondary' });
    expect(loadTasks(root).map((task) => task.manifest.id)).toEqual(['010-a', '011-b']);
  });
});

describe('the loader refuses a task it cannot score', () => {
  it('refuses a task with no acceptance test', () => {
    const root = scratch();
    writeTaskFixture(root, { id: 'no-acceptance', set: 'primary', acceptance: false });
    expect(() => loadTasks(root)).toThrow(TaskFormatError);
    expect(() => loadTasks(root)).toThrow(/acceptance/);
  });

  it('refuses a task whose id does not match its directory', () => {
    const root = scratch();
    patchManifest(writeTaskFixture(root, { id: '001-thing', set: 'primary' }), { id: 'other' });
    expect(() => loadTasks(root)).toThrow(/does not match its directory/);
  });

  it('refuses a task whose declared set does not match its directory', () => {
    const root = scratch();
    patchManifest(writeTaskFixture(root, { id: '002-thing', set: 'secondary' }), { set: 'primary' });
    expect(() => loadTasks(root)).toThrow(/does not match its directory/);
  });

  it('refuses a spec path that escapes the task directory', () => {
    const root = scratch();
    patchManifest(writeTaskFixture(root, { id: '003-thing', set: 'primary' }), { spec: '../../escape.md' });
    expect(() => loadTasks(root)).toThrow(/escapes the task directory/);
  });

  it('refuses a missing spec file', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '004-thing', set: 'primary', spec: false });
    expect(() => loadTasks(root)).toThrow(/spec does not exist as a file/);
  });

  it('refuses a missing snapshot directory', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '005-thing', set: 'primary', snapshot: false });
    expect(() => loadTasks(root)).toThrow(/snapshot does not exist as a directory/);
  });

  it('refuses an unpaired repeated-pattern task', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '006a-thing', set: 'repeated-pattern', pairId: 'pair-1' });
    expect(() => loadTasks(root)).toThrow(/a pair is 2/);
  });

  it('refuses a pairId outside the repeated-pattern set', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '007-thing', set: 'primary', pairId: 'pair-1' });
    expect(() => loadTasks(root)).toThrow(/only meaningful for the repeated-pattern set/);
  });

  it('refuses a repeated-pattern task with no pairId', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '008-thing', set: 'repeated-pattern' });
    expect(() => loadTasks(root)).toThrow(/must carry a pairId/);
  });

  it('refuses an unknown set directory', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '009-thing', set: 'not-a-set' });
    expect(() => loadTasks(root)).toThrow(/unknown set directory/);
  });

  it('refuses an unknown expected policy outcome', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '012-thing', set: 'primary', expectedPolicyOutcome: 'maybe' });
    expect(() => loadTasks(root)).toThrow(/expectedPolicyOutcome/);
  });

  it('refuses a duplicated task id', () => {
    const root = scratch();
    writeTaskFixture(root, { id: '013-thing', set: 'primary' });
    writeTaskFixture(root, { id: '013-thing', set: 'secondary' });
    expect(() => loadTasks(root)).toThrow(/duplicate task id/);
  });

  it('refuses a corpus with no tasks at all', () => {
    const root = scratch();
    mkdirSync(join(root, 'tasks'), { recursive: true });
    expect(() => loadTasks(root)).toThrow(/discovery itself is broken/);
  });
});
