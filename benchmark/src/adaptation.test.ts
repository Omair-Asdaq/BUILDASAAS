import { describe, expect, it } from 'vitest';

import {
  AdaptationGuardError,
  adaptationPreflight,
  admitDevTraces,
  authoriseSemesterTest,
  buildAdaptationFreeze,
  freezeHashOf,
  runAdaptation,
  validateDevEvidence,
  type AdaptationAllowlist,
  type DevEvidence,
} from './adaptation.js';
import { record } from './fixtures.js';
import { canonicalJson, sha256 } from './hash.js';
import { TrainingGuardError } from './training.js';
import type { RecordedSplit, TaskRunRecord } from './types.js';

const split: RecordedSplit = {
  seed: 's',
  devFraction: 0.7,
  algorithm: 'test',
  dev: ['a', 'b'],
  test: ['c'],
};

const allowlist: AdaptationAllowlist = { tasks: ['a', 'b'], source: 'test split#dev' };

function traces(): TaskRunRecord[] {
  return [
    record({ taskId: 'a', split: 'dev', outcome: 'failed', nullReason: 'the coder returned no files' }),
    record({ taskId: 'b', split: 'dev', outcome: 'succeeded' }),
  ];
}

/** Recorded dev evidence, each row naming the run that produced it. */
function evidence(): DevEvidence {
  return {
    source: 'recorded C-revised dev runs, 2026-11-25, transcripts under docs/evidence',
    lessonReruns: [
      {
        taskId: 'a',
        cause: 'null-result',
        beforeRunId: 'run-a-before',
        afterRunId: 'run-a-after',
        beforePassed: false,
        afterPassed: true,
        at: '2026-11-25T00:00:00.000Z',
      },
    ],
    promptMeasurements: [
      { candidateId: 'better', taskId: 'a', runId: 'run-a-better', beforePassed: false, afterPassed: true, at: '2026-11-25T00:00:00.000Z' },
      { candidateId: 'worse', taskId: 'a', runId: 'run-a-worse', beforePassed: false, afterPassed: false, at: '2026-11-25T00:00:00.000Z' },
    ],
    routeMeasurements: [
      { role: 'coder', provider: 'p', model: 'm', quality: 0.9, costPerTaskUsd: 0.01, runIds: ['run-route'], at: '2026-11-25T00:00:00.000Z' },
    ],
  };
}

function request(items: TaskRunRecord[] = traces(), devEvidence: DevEvidence | null = null) {
  return {
    traces: items,
    split,
    canonicalSplitDigest: sha256(canonicalJson(split)),
    allowlist,
    evidence: devEvidence,
    prompts: [
      { id: 'better', template: 'a better prompt' },
      { id: 'worse', template: 'a worse prompt' },
    ],
    routes: [],
    acceptance: { a: 'acceptance-a', b: 'acceptance-b' },
    configs: { D: 'config-d' },
    policy: 'deny-by-default',
    memorySnapshot: 'memory snapshot',
    current: { checksums: 'checksums-hash', split: 'split-hash' },
    validateLesson: () => Promise.resolve(false),
    measureDev: () => Promise.resolve(0),
    qualityFloor: 0.5,
    capUsd: 1,
    now: () => '2026-11-25T00:00:00.000Z',
  };
}

describe('the adaptation guard', () => {
  it('refuses an unknown task id rather than learning from it', () => {
    expect(() =>
      admitDevTraces([record({ taskId: 'invented', split: 'dev' })], split, allowlist),
    ).toThrow(AdaptationGuardError);
    expect(() =>
      admitDevTraces([record({ taskId: 'invented', split: 'dev' })], split, allowlist),
    ).toThrow(/not in the frozen dev allowlist/);
  });

  it('refuses a test-split id by trusted identity, even when the record says dev', () => {
    expect(() =>
      admitDevTraces([record({ taskId: 'c', split: 'dev' })], split, allowlist),
    ).toThrow(TrainingGuardError);
  });

  it('refuses a held-out task by its set, with no split file needed', () => {
    expect(() =>
      admitDevTraces(
        [record({ taskId: 'a', taskSet: 'heldout-standard', split: 'dev' })],
        split,
        allowlist,
      ),
    ).toThrow(/held-out task/);
  });

  it('refuses an allowlist that names a test-split task', () => {
    expect(() =>
      admitDevTraces(traces(), split, { tasks: ['a', 'c'], source: 'tampered' }),
    ).toThrow(/names c, which the recorded split holds out as test/);
  });

  it('refuses a replacement split before trace admission, even when it relabels the test id as dev', async () => {
    const replaced: RecordedSplit = { ...split, dev: ['a', 'b', 'c'], test: [] };
    const relabelled = record({ taskId: 'c', split: 'dev', outcome: 'failed', nullReason: 'boom' });
    await expect(
      runAdaptation({
        ...request([relabelled], evidence()),
        split: replaced,
        allowlist: { tasks: ['a', 'b', 'c'], source: 'tampered' },
      }),
    ).rejects.toThrow(/not the canonical corpus split/);
  });
});

describe('recorded dev evidence', () => {
  it('refuses a row without a run id or with an unknown task', () => {
    expect(() =>
      validateDevEvidence(
        { source: 's', lessonReruns: [{ taskId: 'a', beforeRunId: '', afterRunId: 'r', beforePassed: false, afterPassed: true, at: 'now' }] },
        allowlist,
      ),
    ).toThrow(/no run id/);
    expect(() =>
      validateDevEvidence({ source: 's', promptMeasurements: [{ candidateId: 'x', taskId: 'zzz', runId: 'r', beforePassed: false, afterPassed: true, at: 'now' }] }, allowlist),
    ).toThrow(/not in the frozen dev allowlist/);
    expect(() =>
      validateDevEvidence({ source: 's', routeMeasurements: [{ role: 'coder', provider: 'p', model: 'm', quality: 0.9, costPerTaskUsd: 0.1, runIds: [], at: 'now' }] }, allowlist),
    ).toThrow(/names no run id/);
  });
});

describe('the seven-step adaptation workflow', () => {
  it('keeps only evidence-validated lessons and prompts, and freezes as final with recorded evidence', async () => {
    const run = await runAdaptation(request(traces(), evidence()));
    expect(run.steps.map((step) => step.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(run.collected).toBe(2);
    // The lesson is validated by a same-task rerun that failed before and passed after.
    expect(run.lessons).toHaveLength(1);
    expect(run.beforeAfter.find((entry) => entry.kind === 'lesson')?.evidence).toEqual([
      'run-a-before',
      'run-a-after',
    ]);
    // "better" improves on the paired before rate (0); "worse" does not.
    expect(run.refinement.chosen?.id).toBe('better');
    expect(run.beforeAfter.find((entry) => entry.id === 'better')).toMatchObject({
      kept: true,
      before: 0,
      after: 1,
      evidence: ['run-a-better'],
    });
    expect(run.beforeAfter.find((entry) => entry.id === 'worse')).toMatchObject({ kept: false });
    expect(run.routing.choices.map((choice) => choice.role)).toEqual(['coder']);
    // The freeze is final only because evidence was supplied, and it names the evidence hash.
    expect(run.freeze.source).toBe('recorded-dev-evidence');
    expect(run.freeze.final).toBe(true);
    expect(run.freeze.evidence).toMatch(/^[0-9a-f]{64}$/);
    expect(freezeHashOf(run.freeze)).toBe(run.freeze.hash);
    expect(run.preflight.blockers).toEqual([]);
    expect(run.preflight.readyForTest).toBe(false);
  });

  it('labels the offline preflight and refuses to make it a final freeze', async () => {
    const run = await runAdaptation(request());
    expect(run.freeze.source).toBe('offline-preflight');
    expect(run.freeze.final).toBe(false);
    expect(run.freeze.evidence).toBeNull();
    expect(run.lessons).toEqual([]);
    expect(run.preflight.readyToFreeze).toBe(false);
    expect(run.preflight.blockers.join(' ')).toMatch(/offline preflight/);
  });

  it('produces the same versions and freeze for the same evidence', async () => {
    const first = await runAdaptation(request(traces(), evidence()));
    const second = await runAdaptation(request(traces(), evidence()));
    expect(second.versions.map((entry) => entry.version)).toEqual(first.versions.map((entry) => entry.version));
    expect(second.freeze.hash).toBe(first.freeze.hash);
  });

  it('changes the freeze when the frozen evidence changes', async () => {
    const first = await runAdaptation(request(traces(), evidence()));
    const changed = await runAdaptation({
      ...request(traces(), evidence()),
      acceptance: { a: 'different-acceptance', b: 'acceptance-b' },
    });
    expect(changed.freeze.hash).not.toBe(first.freeze.hash);
  });

  it('refuses to preflight a tampered freeze', () => {
    const freeze = buildAdaptationFreeze({
      at: '2026-11-25T00:00:00.000Z',
      prompts: { better: 'hash' },
      lessons: [],
      routes: [],
      tasks: 'a,b',
      checksums: 'checksums-hash',
      split: 'split-hash',
      configs: { D: 'config-d' },
      acceptance: { a: 'acceptance-a' },
      memorySnapshot: 'memory',
      policy: 'policy',
      evidence: evidence(),
    });
    const result = adaptationPreflight({
      freeze: { ...freeze, hash: '0'.repeat(64) },
      split,
      allowlist,
      current: { checksums: 'checksums-hash', split: 'split-hash' },
    });
    expect(result.blockers.join(' ')).toMatch(/freeze hash does not match its contents/);
    expect(result.readyForTest).toBe(false);
  });

  it('refuses a test id in the allowlist at preflight, not just at admission', () => {
    const freeze = buildAdaptationFreeze({
      at: '2026-11-25T00:00:00.000Z',
      prompts: {},
      lessons: [],
      routes: [],
      tasks: 'a,c',
      checksums: 'checksums-hash',
      split: 'split-hash',
      configs: {},
      acceptance: {},
      memorySnapshot: 'memory',
      policy: 'policy',
      evidence: evidence(),
    });
    const result = adaptationPreflight({ freeze, split, allowlist: { tasks: ['a', 'c'], source: 'tampered' } });
    expect(result.readyToFreeze).toBe(false);
    expect(result.blockers.join(' ')).toMatch(/the allowlist names a test-split task: c/);
  });
});

describe('the freeze is bound to the whole corpus record', () => {
  it('changes when the checksum manifest or the split changes', async () => {
    const base = await runAdaptation(request(traces(), evidence()));
    const otherChecksums = await runAdaptation({
      ...request(traces(), evidence()),
      current: { checksums: 'a-different-manifest', split: 'split-hash' },
    });
    const otherSplit = await runAdaptation({
      ...request(traces(), evidence()),
      current: { checksums: 'checksums-hash', split: 'a-different-split' },
    });
    expect(otherChecksums.freeze.hash).not.toBe(base.freeze.hash);
    expect(otherSplit.freeze.hash).not.toBe(base.freeze.hash);
  });

  it('compares the freeze to the current files at preflight', async () => {
    const run = await runAdaptation(request(traces(), evidence()));
    const stale = adaptationPreflight({
      freeze: run.freeze,
      split,
      allowlist,
      current: { checksums: 'a-different-manifest', split: 'split-hash' },
    });
    expect(stale.readyToFreeze).toBe(false);
    expect(stale.blockers.join(' ')).toMatch(/checksum manifest changed after the freeze/);

    const currentSplit = adaptationPreflight({
      freeze: run.freeze,
      split,
      allowlist,
      current: { checksums: 'checksums-hash', split: 'a-different-split' },
    });
    expect(currentSplit.blockers.join(' ')).toMatch(/recorded split changed after the freeze/);

    const matching = adaptationPreflight({
      freeze: run.freeze,
      split,
      allowlist,
      current: { checksums: 'checksums-hash', split: 'split-hash' },
    });
    expect(matching.blockers).toEqual([]);
    expect(matching.readyToFreeze).toBe(true);
  });
});

describe('the semester test gate', () => {
  it('does not gate a dev run', () => {
    const result = authoriseSemesterTest({
      splitName: 'dev',
      freeze: null,
      current: { checksums: 'c', split: 's' },
      ownerAuthorization: null,
    });
    expect(result.authorised).toBe(true);
  });

  it('refuses an offline preflight freeze even with the right hash', async () => {
    const offline = await runAdaptation(request());
    const current = { checksums: 'checksums-hash', split: 'split-hash' };
    const result = authoriseSemesterTest({
      splitName: 'test',
      freeze: offline.freeze,
      current,
      ownerAuthorization: offline.freeze.hash,
    });
    expect(result.authorised).toBe(false);
    expect(result.reasons.join(' ')).toMatch(/offline preflight/);
  });

  it('refuses a test run with no freeze, a stale freeze, or no matching owner authorization', async () => {
    const run = await runAdaptation(request(traces(), evidence()));
    const current = { checksums: 'checksums-hash', split: 'split-hash' };
    expect(
      authoriseSemesterTest({ splitName: 'test', freeze: null, current, ownerAuthorization: run.freeze.hash })
        .authorised,
    ).toBe(false);
    expect(
      authoriseSemesterTest({
        splitName: 'test',
        freeze: run.freeze,
        current: { checksums: 'other', split: 'split-hash' },
        ownerAuthorization: run.freeze.hash,
      }).reasons.join(' '),
    ).toMatch(/checksum manifest/);
    expect(
      authoriseSemesterTest({ splitName: 'test', freeze: run.freeze, current, ownerAuthorization: null }).reasons.join(
        ' ',
      ),
    ).toMatch(/owner authorization/);
    expect(
      authoriseSemesterTest({ splitName: 'test', freeze: run.freeze, current, ownerAuthorization: 'yes' }).authorised,
    ).toBe(false);
  });

  it('authorises only the exact final freeze the owner named, on the current files', async () => {
    const run = await runAdaptation(request(traces(), evidence()));
    const current = { checksums: 'checksums-hash', split: 'split-hash' };
    expect(
      authoriseSemesterTest({ splitName: 'test', freeze: run.freeze, current, ownerAuthorization: run.freeze.hash }),
    ).toEqual({ authorised: true, reasons: [] });
  });
});
