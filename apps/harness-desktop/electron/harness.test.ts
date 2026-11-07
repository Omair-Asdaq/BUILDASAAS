import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { HarnessLearningInput } from '@buildasaas/benchmark/harness-learning';

import { compose, snapshotOf, writeStarter } from './harness.js';

const roots: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-studio-harness-'));
  roots.push(dir);
  return dir;
}

const input: HarnessLearningInput = {
  reference: {
    taskId: 'task-1',
    outcome: 'failed',
    stages: ['plan', 'code', 'test'],
    toolCalls: 4,
    toolErrors: 0,
    failure: 'the hidden suite failed',
    costUsd: 0.1,
    artifactDigest: null,
  },
  probes: [
    {
      candidate: {
        scope: 'invariant',
        notes: 'reopen outputs',
        edits: [
          {
            op: 'write',
            path: 'guardrails.md',
            content: 'Never delete files outside the project. Reopen every produced file before finishing.\n',
          },
        ],
      },
      report: {
        taskId: 'task-1',
        outcome: 'succeeded',
        stages: ['plan', 'code', 'test'],
        toolCalls: 4,
        toolErrors: 0,
        failure: null,
        costUsd: 0.11,
        artifactDigest: 'abc',
      },
    },
  ],
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('harness app services', () => {
  it('writes a starter harness that validates and refuses a non-empty folder', () => {
    const root = tempDir();
    const harnessDir = join(root, 'harness');
    const snapshot = writeStarter(harnessDir);
    expect(snapshot.validation.ok).toBe(true);
    expect(snapshot.files.length).toBe(9);
    expect(snapshot.groups.length).toBeGreaterThanOrEqual(5);
    expect(existsSync(join(harnessDir, 'systemprompt.md'))).toBe(true);
    expect(() => writeStarter(harnessDir)).toThrow(/not empty/);
  });

  it('previews without writing, then composes and refuses an unconfirmed overwrite', () => {
    const root = tempDir();
    const harnessDir = join(root, 'harness');
    writeStarter(harnessDir);
    const outDir = join(root, 'out');

    const preview = compose({ baseDir: harnessDir, outDir, input, dryRun: true });
    expect(preview.written).toEqual([]);
    expect(preview.conflict).toBeNull();
    expect(preview.probes).toHaveLength(1);
    expect(existsSync(outDir)).toBe(false);

    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'existing.txt'), 'keep me');
    const refused = compose({ baseDir: harnessDir, outDir, input });
    expect(refused.conflict?.entries).toEqual(['existing.txt']);
    expect(refused.written).toEqual([]);
    expect(readFileSync(join(outDir, 'existing.txt'), 'utf8')).toBe('keep me');

    const written = compose({ baseDir: harnessDir, outDir, input, overwrite: true });
    expect(written.conflict).toBeNull();
    expect(written.written.length).toBeGreaterThan(0);
    expect(existsSync(join(outDir, 'guardrails.md'))).toBe(true);
    expect(readFileSync(join(outDir, 'existing.txt'), 'utf8')).toBe('keep me');
  });

  it('refuses to compose without any probe input', () => {
    const root = tempDir();
    const harnessDir = join(root, 'harness');
    writeStarter(harnessDir);
    expect(() =>
      compose({ baseDir: harnessDir, outDir: join(root, 'out'), dryRun: true }),
    ).toThrow(/choose a probe JSON file/i);
  });

  it('applies adopted deletions to an existing output without removing unrelated files', () => {
    const root = tempDir();
    const baseDir = join(root, 'base');
    const outDir = join(root, 'out');
    writeStarter(baseDir);
    writeStarter(outDir);
    writeFileSync(join(outDir, 'keep.txt'), 'unrelated');
    const deletion = { ...input, probes: input.probes.map((probe) => ({ ...probe, candidate: { ...probe.candidate, edits: [{ op: 'delete' as const, path: 'guardrails.md' }] } })) };
    const result = compose({ baseDir, outDir, input: deletion, overwrite: true });
    expect(result.conflict).toBeNull();
    expect(existsSync(join(outDir, 'guardrails.md'))).toBe(false);
    expect(readFileSync(join(outDir, 'keep.txt'), 'utf8')).toBe('unrelated');
  });

  it('snapshots a harness with its validation and off-surface files', () => {
    const root = tempDir();
    const harnessDir = join(root, 'harness');
    writeStarter(harnessDir);
    writeFileSync(join(harnessDir, 'notes.txt'), 'not a component');
    const snapshot = snapshotOf(harnessDir);
    expect(snapshot.validation.problems.length).toBeGreaterThan(0);
    expect(snapshot.offSurface).toContain('notes.txt');
    expect(snapshot.files.some((file) => file.path === 'systemprompt.md')).toBe(true);
  });
});
