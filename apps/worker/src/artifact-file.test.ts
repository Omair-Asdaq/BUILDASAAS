import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ARTIFACT_VERSION } from '@buildasaas/runtime';
import type { PlanArtifact, VerificationArtifact } from '@buildasaas/runtime';
import { afterAll, describe, expect, it } from 'vitest';

import { ARTIFACTS_FILE, FileArtifactStore } from './artifact-file.js';

const dirs: string[] = [];

function file(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-artifacts-'));
  dirs.push(dir);
  return join(dir, ARTIFACTS_FILE);
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const plan = (text: string): PlanArtifact => ({
  kind: 'plan',
  v: ARTIFACT_VERSION,
  typed: false,
  text,
  conventions: [],
  steps: [],
  filesToChange: [],
  acceptanceCriteria: [],
  openQuestions: [],
  specHash: 'spec-hash',
});

const verdict: VerificationArtifact = {
  kind: 'verification',
  v: ARTIFACT_VERSION,
  accepted: true,
  independent: true,
  family: 'family-b',
  findings: [],
  detail: 'accepted',
  upstream: 'build-hash',
};

describe('a run’s artifacts kept beside its workspace', () => {
  it('reads back the newest artifact of each kind, and nothing before one is recorded', async () => {
    const store = new FileArtifactStore(file(), 'run-1');
    expect(await store.latest('run-1', 'plan')).toBeNull();
    await store.append('run-1', plan('first'));
    await store.append('run-1', verdict);
    await store.append('run-1', plan('second'));
    expect((await store.latest('run-1', 'plan'))?.text).toBe('second');
    expect(await store.latest('run-1', 'verification')).toEqual(verdict);
    expect(await store.latest('run-1', 'build')).toBeNull();
  });

  it('survives the process: a new store over the same file reads what the old one wrote', async () => {
    const path = file();
    await new FileArtifactStore(path, 'run-1').append('run-1', plan('kept'));
    expect((await new FileArtifactStore(path, 'run-1').latest('run-1', 'plan'))?.text).toBe('kept');
  });

  it('skips a line torn by a crash and an artifact of another version, rather than resuming either', async () => {
    const path = file();
    const store = new FileArtifactStore(path, 'run-1');
    await store.append('run-1', plan('whole'));
    appendFileSync(
      path,
      `${JSON.stringify({ ...plan('future'), v: ARTIFACT_VERSION + 1 })}\n`,
      'utf8',
    );
    appendFileSync(path, '{"kind":"plan","v":1,"te', 'utf8');
    expect((await store.latest('run-1', 'plan'))?.text).toBe('whole');
  });

  it('creates its directory on the first write, so a run with no workspace can still record an image', async () => {
    // A release run writes no workspace of its own: its `build-image` stage packages another run's, and
    // then files the image it built here. The directory does not exist yet, and that must not be an error.
    const dir = mkdtempSync(join(tmpdir(), 'buildasaas-artifacts-'));
    dirs.push(dir);
    const path = join(dir, 'nested', 'deeper', ARTIFACTS_FILE);
    await new FileArtifactStore(path, 'release-1').append('release-1', verdict);
    expect((await new FileArtifactStore(path, 'release-1').latest('release-1', 'verification'))?.accepted).toBe(
      true,
    );
  });

  it('refuses another run’s id: one file is one run’s record', async () => {
    const store = new FileArtifactStore(file(), 'run-1');
    await expect(store.append('run-2', plan('x'))).rejects.toThrow(/each run keeps its own/);
    await expect(store.latest('run-2', 'plan')).rejects.toThrow(/each run keeps its own/);
  });
});
