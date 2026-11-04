import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { checksumManifest, checksumManifestHash } from './checksums.js';
import { writeTaskFixture } from './fixtures.js';
import {
  FREEZE_FILE,
  TEST_RUN_REPEATS,
  TestSplitNotAuthorisedError,
  assertCanRecord,
  assertRunAuthorised,
  authoriseRun,
  freezeState,
  writeFreezeMarker,
} from './freeze.js';
import { loadTasks } from './manifest.js';
import { computeSplit } from './split.js';
import type { ChecksumManifest } from './types.js';

const roots: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-freeze-'));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function manifestFixture(suffix = ''): ChecksumManifest {
  const root = scratch();
  writeTaskFixture(root, { id: `600-a${suffix}`, set: 'primary' });
  writeTaskFixture(root, { id: `601-b${suffix}`, set: 'secondary' });
  const tasks = loadTasks(root);
  return checksumManifest(tasks, computeSplit(tasks, { seed: 'freeze', devFraction: 0.5 }));
}

describe('the freeze state', () => {
  it('refuses recording when any freeze marker exists, even if malformed', () => {
    const root = scratch();
    expect(() => assertCanRecord(root)).not.toThrow();
    writeFileSync(join(root, FREEZE_FILE), '{ malformed', 'utf8');
    expect(() => assertCanRecord(root)).toThrow(/record refused/);
  });

  it('reports unfrozen with the reason when there is no marker', () => {
    const state = freezeState(scratch(), manifestFixture());
    expect(state.frozen).toBe(false);
    expect(state.reason).toContain(FREEZE_FILE);
  });

  it('reports unfrozen when there is no checksum manifest for the marker to cover', () => {
    const root = scratch();
    writeFreezeMarker(root, manifestFixture(), '2026-01-01T00:00:00.000Z');
    const state = freezeState(root, null);
    expect(state.frozen).toBe(false);
    expect(state.reason).toContain('no checksum manifest');
  });

  it('is frozen once the marker is written over the manifest', () => {
    const root = scratch();
    const checksums = manifestFixture();
    const marker = writeFreezeMarker(root, checksums, '2026-01-01T00:00:00.000Z');
    expect(marker.testSplit).toBe(checksums.testSplit);
    expect(freezeState(root, checksums).frozen).toBe(true);
  });

  it('is not frozen when the marker covers a different corpus', () => {
    const root = scratch();
    writeFreezeMarker(root, manifestFixture(), '2026-01-01T00:00:00.000Z');
    const other = manifestFixture('-other');
    const state = freezeState(root, other);
    expect(state.frozen).toBe(false);
    expect(state.reason).toContain('different checksum manifest');
  });

  it('is not frozen when the marker names a different test split', () => {
    const root = scratch();
    const checksums = manifestFixture();
    writeFileSync(
      join(root, FREEZE_FILE),
      JSON.stringify({ at: 'now', checksums: checksumManifestHash(checksums), testSplit: 'other' }),
      'utf8',
    );
    const state = freezeState(root, checksums);
    expect(state.frozen).toBe(false);
    expect(state.reason).toContain('different test split');
  });

  it('is not frozen when the marker is unreadable or incomplete', () => {
    const root = scratch();
    writeFileSync(join(root, FREEZE_FILE), '{ not json', 'utf8');
    expect(freezeState(root, manifestFixture()).frozen).toBe(false);
    writeFileSync(join(root, FREEZE_FILE), JSON.stringify({ at: 'now' }), 'utf8');
    expect(freezeState(root, manifestFixture()).reason).toContain('incomplete');
  });

  it('writes a marker that records the checksum manifest hash', () => {
    const root = scratch();
    writeFreezeMarker(root, manifestFixture(), '2026-01-01T00:00:00.000Z');
    const written = JSON.parse(readFileSync(join(root, FREEZE_FILE), 'utf8')) as { checksums: string };
    expect(written.checksums).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('the test-split guard', () => {
  it('authorises a dev run with no freeze and no confirmation', () => {
    const decision = authoriseRun({
      splitName: 'dev',
      repeats: 1,
      confirmed: false,
      benchmarkRoot: scratch(),
      checksums: null,
    });
    expect(decision.authorised).toBe(true);
  });

  it('refuses a test run and names every missing condition at once', () => {
    const decision = authoriseRun({
      splitName: 'test',
      repeats: 1,
      confirmed: false,
      benchmarkRoot: scratch(),
      checksums: manifestFixture(),
    });
    expect(decision.authorised).toBe(false);
    expect(decision.reasons).toHaveLength(3);
    expect(decision.reasons.join(' ')).toContain(FREEZE_FILE);
    expect(decision.reasons.join(' ')).toContain('confirmation');
    expect(decision.reasons.join(' ')).toContain('repeats');
  });

  it('still refuses without the confirmation when the corpus is frozen', () => {
    const root = scratch();
    const checksums = manifestFixture();
    writeFreezeMarker(root, checksums, '2026-01-01T00:00:00.000Z');
    const decision = authoriseRun({ splitName: 'test', repeats: 3, confirmed: false, benchmarkRoot: root, checksums });
    expect(decision.authorised).toBe(false);
    expect(decision.reasons.join(' ')).toContain('confirmation');
  });

  it('still refuses with the confirmation when the corpus is not frozen', () => {
    const decision = authoriseRun({
      splitName: 'test',
      repeats: 3,
      confirmed: true,
      benchmarkRoot: scratch(),
      checksums: manifestFixture(),
    });
    expect(decision.authorised).toBe(false);
    expect(decision.reasons.join(' ')).toContain(FREEZE_FILE);
  });

  it('authorises only a frozen, confirmed, repeated test run', () => {
    const root = scratch();
    const checksums = manifestFixture();
    writeFreezeMarker(root, checksums, '2026-01-01T00:00:00.000Z');
    const decision = authoriseRun({
      splitName: 'test',
      repeats: TEST_RUN_REPEATS,
      confirmed: true,
      benchmarkRoot: root,
      checksums,
    });
    expect(decision.authorised).toBe(true);
    expect(decision.freeze.frozen).toBe(true);
  });

  it('throws a named error that carries the reasons', () => {
    expect(() =>
      assertRunAuthorised({
        splitName: 'test',
        repeats: 3,
        confirmed: false,
        benchmarkRoot: scratch(),
        checksums: manifestFixture(),
      }),
    ).toThrow(TestSplitNotAuthorisedError);
  });
});
