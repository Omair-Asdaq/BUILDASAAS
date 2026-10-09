import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { checksumManifest, checksumManifestHash, verifyChecksums } from './checksums.js';
import { writeTaskFixture } from './fixtures.js';
import { hashDirectory, sha256 } from './hash.js';
import { loadTasks } from './manifest.js';
import { computeSplit } from './split.js';
import type { ChecksumManifest } from './types.js';

const roots: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-checksums-'));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function corpus(): { root: string; tasks: ReturnType<typeof loadTasks>; split: ReturnType<typeof computeSplit> } {
  const root = scratch();
  writeTaskFixture(root, { id: '400-a', set: 'primary' });
  writeTaskFixture(root, { id: '401-b', set: 'secondary' });
  writeTaskFixture(root, { id: '402-c', set: 'injected-fault' });
  writeTaskFixture(root, { id: '403-d', set: 'deployment-remediation' });
  const tasks = loadTasks(root);
  return { root, tasks, split: computeSplit(tasks, { seed: 'checksums', devFraction: 0.5 }) };
}

describe('the checksum manifest', () => {
  it('covers exactly the test-split tasks', () => {
    const { tasks, split } = corpus();
    const manifest = checksumManifest(tasks, split);
    expect(Object.keys(manifest.testTasks).sort()).toEqual([...split.test].sort());
    expect(Object.keys(manifest.devTasks).sort()).toEqual([...split.dev].sort());
  });

  it('is stable: the same corpus produces the same manifest and the same hash', () => {
    const { tasks, split } = corpus();
    const first = checksumManifest(tasks, split);
    const second = checksumManifest([...tasks].reverse(), { ...split, dev: [...split.dev].reverse() });
    expect(second).toEqual(first);
    expect(checksumManifestHash(second)).toBe(checksumManifestHash(first));
  });

  it('verifies a manifest taken over the corpus', () => {
    const { tasks, split } = corpus();
    const check = verifyChecksums(checksumManifest(tasks, split), tasks, split);
    expect(check).toEqual({ ok: true, problems: [] });
  });

  it('refuses a test task that has changed since the manifest was taken', () => {
    const { root, tasks, split } = corpus();
    const recorded = checksumManifest(tasks, split);
    const changed = split.test[0];
    expect(changed).toBeDefined();
    const task = loadTasks(root).find((entry) => entry.manifest.id === changed);
    expect(task).toBeDefined();
    if (task === undefined) {
      return;
    }
    writeFileSync(join(task.dir, 'spec.md'), '# changed\n', 'utf8');

    const check = verifyChecksums(recorded, loadTasks(root), split);
    expect(check.ok).toBe(false);
    expect(check.problems.join(' ')).toContain('changed since the checksums were recorded');
  });

  it('refuses a manifest that misses a test task', () => {
    const { tasks, split } = corpus();
    const recorded = checksumManifest(tasks, split);
    const first = split.test[0] ?? '';
    const partial: ChecksumManifest = {
      ...recorded,
      testTasks: Object.fromEntries(Object.entries(recorded.testTasks).filter(([id]) => id !== first)),
    };
    expect(verifyChecksums(partial, tasks, split).problems.join(' ')).toContain('not covered by the checksum manifest');
  });

  it('refuses a manifest that names a task which is not in the test split', () => {
    const { tasks, split } = corpus();
    const recorded = checksumManifest(tasks, split);
    const withExtra: ChecksumManifest = {
      ...recorded,
      testTasks: { ...recorded.testTasks, '999-ghost': sha256('ghost') },
    };
    expect(verifyChecksums(withExtra, tasks, split).problems.join(' ')).toContain('not in the test split');
  });

  it('refuses a test-split hash taken over a different assignment', () => {
    const { tasks, split } = corpus();
    const recorded = checksumManifest(tasks, split);
    const check = verifyChecksums({ ...recorded, testSplit: sha256('some other split') }, tasks, split);
    expect(check.problems.join(' ')).toContain('does not match the test split on disk');
  });

  it('refuses an unsupported algorithm', () => {
    const { tasks, split } = corpus();
    const recorded = checksumManifest(tasks, split);
    const check = verifyChecksums({ ...recorded, algorithm: 'md5' as 'sha256' }, tasks, split);
    expect(check.problems.join(' ')).toContain('unsupported checksum algorithm');
  });

  it('hashes a checkout the same way with CRLF and with LF', () => {
    const windows = scratch();
    const unix = scratch();
    writeTaskFixture(windows, { id: '500-crlf', set: 'primary' });
    writeTaskFixture(unix, { id: '500-crlf', set: 'primary' });
    for (const root of [windows, unix]) {
      const spec = join(root, 'tasks', 'primary', '500-crlf', 'spec.md');
      const text = readFileSync(spec, 'utf8');
      writeFileSync(spec, root === windows ? text.replace(/\n/g, '\r\n') : text, 'utf8');
    }
    expect(hashDirectory(join(windows, 'tasks', 'primary', '500-crlf'))).toBe(
      hashDirectory(join(unix, 'tasks', 'primary', '500-crlf')),
    );
  });
});
