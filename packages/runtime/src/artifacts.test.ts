import { describe, expect, it } from 'vitest';

import {
  ARTIFACT_VERSION,
  InMemoryArtifactStore,
  artifactHash,
  baselineFromBuild,
  canonicalJson,
  parsePlanArtifact,
  readArtifact,
  specHash,
  untypedPlan,
} from './artifacts.js';
import type { BuildArtifact } from './artifacts.js';

const SPEC = 'Filter soft-deleted rows out of src/rows.ts.';

const typedReply = JSON.stringify({
  conventions: ['TypeScript ES modules', 'vitest'],
  steps: [{ text: 'Filter rows whose deletedAt is set', files: ['./src/rows.ts'] }],
  filesToChange: ['src\\rows.ts', 'src/rows.ts'],
  acceptanceCriteria: ['a soft-deleted row is never returned'],
  openQuestions: [],
});

describe('a typed plan', () => {
  it('reads the shape, normalises the paths and renders what the coder reads', () => {
    const read = parsePlanArtifact(`Here it is:\n${typedReply}`, SPEC);
    if (!('artifact' in read)) {
      throw new Error(read.error);
    }
    expect(read.artifact.typed).toBe(true);
    expect(read.artifact.steps[0]?.files).toEqual(['src/rows.ts']);
    // `src\rows.ts` and `src/rows.ts` are the same file once normalised, so it is listed once.
    expect(read.artifact.filesToChange).toEqual(['src/rows.ts']);
    expect(read.artifact.specHash).toBe(specHash(SPEC));
    expect(read.artifact.text).toContain(
      '1. Filter rows whose deletedAt is set (files: src/rows.ts)',
    );
    expect(read.artifact.text).toContain(
      'Acceptance criteria:\n- a soft-deleted row is never returned',
    );
    expect(read.artifact.text).not.toContain('Open questions');
  });

  it('names what it cannot read instead of guessing', () => {
    expect(parsePlanArtifact('no json here', SPEC)).toEqual({
      error: 'the reply holds no JSON object',
    });
    expect(parsePlanArtifact('{"steps": []}', SPEC)).toEqual({
      error: 'steps is missing or empty',
    });
    expect(parsePlanArtifact('{"steps": [{"text": "  "}]}', SPEC)).toEqual({
      error: 'step 1 has no text',
    });
    expect(parsePlanArtifact('{"steps": [{"text": "a"}], "openQuestions": "none"}', SPEC)).toEqual({
      error: 'openQuestions is not a list',
    });
  });

  it('keeps prose as an untyped plan that says so', () => {
    const plan = untypedPlan('1. do it', SPEC);
    expect(plan.typed).toBe(false);
    expect(plan.text).toBe('1. do it');
    expect(plan.steps).toEqual([]);
  });
});

describe('stored artifacts', () => {
  const build: BuildArtifact = {
    kind: 'build',
    v: ARTIFACT_VERSION,
    attempt: 1,
    summary: 'filter',
    files: [
      { path: 'src/rows.ts', before: 'old', after: 'new' },
      { path: 'src/added.ts', before: null, after: 'added' },
    ],
    checks: [{ name: 'build', status: 'passed', detail: 'ok' }],
    passed: true,
    qa: null,
    knownLimitations: [],
    upstream: null,
  };

  it('hashes equal values equally, whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
    expect(artifactHash(build)).toBe(artifactHash({ ...build }));
    expect(artifactHash(build)).not.toBe(artifactHash({ ...build, attempt: 2 }));
  });

  it('reads back only what this version understands', () => {
    expect(readArtifact(build)).toEqual(build);
    expect(readArtifact({ ...build, v: 2 })).toBeNull();
    expect(readArtifact({ ...build, files: [{ path: 'x' }] })).toBeNull();
    expect(readArtifact({ kind: 'plan' })).toBeNull();
    expect(readArtifact('build')).toBeNull();
  });

  it('rebuilds the baseline from a build the workspace still holds, and refuses one it does not', () => {
    const current = new Map([
      ['src/rows.ts', 'new'],
      ['src/added.ts', 'added'],
      ['src/other.ts', 'kept'],
    ]);
    expect([...(baselineFromBuild(current, build) ?? new Map()).entries()].sort()).toEqual([
      ['src/other.ts', 'kept'],
      ['src/rows.ts', 'old'],
    ]);
    expect(
      baselineFromBuild(new Map([...current, ['src/rows.ts', 'edited since']]), build),
    ).toBeNull();
  });

  it('keeps the newest artifact of a kind per run, as a copy', async () => {
    const store = new InMemoryArtifactStore();
    const plan = untypedPlan('first', SPEC);
    await store.append('run-1', plan);
    await store.append('run-1', build);
    await store.append('run-1', untypedPlan('second', SPEC));
    plan.text = 'mutated after it was recorded';

    expect((await store.latest('run-1', 'plan'))?.text).toBe('second');
    expect((await store.latest('run-1', 'build'))?.attempt).toBe(1);
    expect(await store.latest('run-2', 'plan')).toBeNull();
    expect(store.all('run-1')[0]).toMatchObject({ kind: 'plan', text: 'first' });
  });
});
