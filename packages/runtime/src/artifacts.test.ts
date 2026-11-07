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
import type { BuildArtifact, ResearchDiscoveryArtifact, ResearchReportArtifact } from './artifacts.js';
import type { ContextManifest } from './context/select.js';

const SPEC = 'Filter soft-deleted rows out of src/rows.ts.';

const CONTEXT: ContextManifest = {
  policy: 'adaptive',
  policyVersion: 'context@1',
  stage: 'code',
  budgetChars: 60_000,
  usedChars: 40,
  included: [{ path: 'src/rows.ts', reason: 'named by the task', chars: 40, truncated: false }],
  omitted: [{ path: 'pnpm-lock.yaml', reason: 'lockfile' }],
};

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

describe('research artifacts', () => {
  const discovery: ResearchDiscoveryArtifact = {
    kind: 'research-discovery',
    v: ARTIFACT_VERSION,
    generatedAt: '2026-11-01T10:00:00.000Z',
    goal: 'Find invoicing pains',
    market: 'invoicing',
    mode: 'auto',
    provider: 'duckduckgo',
    attempts: [
      { provider: 'brave', ok: false, error: 'Brave Search failed (HTTP 500)', resultCount: 0 },
      { provider: 'duckduckgo', ok: true, error: null, resultCount: 2 },
    ],
    queries: [{ query: 'invoicing pain forums', category: 'community', rationale: 'forums' }],
    candidates: [
      {
        url: 'https://forum.example/invoicing',
        title: 'Invoicing is slow',
        host: 'forum.example',
        category: 'community',
        rank: 1,
        status: 'included',
        reason: null,
        query: 'invoicing pain forums',
        provider: 'duckduckgo',
      },
      {
        url: 'https://spam.example/x',
        title: 'Spam',
        host: 'spam.example',
        category: 'market',
        rank: 4,
        status: 'excluded',
        reason: 'its domain is excluded (spam.example)',
        query: 'invoicing pain forums',
        provider: 'duckduckgo',
      },
    ],
    sources: [
      {
        id: 'src-abc',
        url: 'https://forum.example/invoicing',
        category: 'community',
        reliability: 0.6,
        query: 'invoicing pain forums',
        rank: 1,
        provider: 'duckduckgo',
      },
    ],
    coverage: { covered: ['community'], missing: ['market'] },
    rounds: 1,
    detail: '1 source from 1 query via duckduckgo.',
  };

  const report: ResearchReportArtifact = {
    kind: 'research-report',
    v: ARTIFACT_VERSION,
    generatedAt: '2026-11-01T10:01:00.000Z',
    goal: 'Find invoicing pains',
    market: 'invoicing',
    sources: [
      {
        id: 'src-abc',
        url: 'https://forum.example/invoicing',
        category: 'community',
        outcome: 'read',
        reason: null,
        characters: 120,
        evidence: 2,
        reliability: 0.6,
      },
      {
        id: 'src-def',
        url: 'https://reviews.example/acme',
        category: 'review',
        outcome: 'failed',
        reason: 'robots.txt disallows /acme: not fetched',
        characters: 0,
        evidence: 0,
        reliability: 0.6,
      },
    ],
    findings: [
      {
        title: 'Invoicing is slow and manual.',
        score: 0.8,
        mentions: 2,
        severity: 0.6,
        sources: ['https://forum.example/invoicing'],
        quotes: [{ quote: 'invoicing is slow and manual', url: 'https://forum.example/invoicing' }],
      },
    ],
    extraction: { records: 3, unsupported: 1, malformed: 0, truncated: 0, failed: [] },
    gate: { evidenceComplete: true, unsourced: 0 },
    coverage: { covered: ['community'], missing: ['review'] },
    rubricVersion: 'rubric@1',
    grouping: 'Grouped by the model over verified complaints.',
  };

  it('reads both research artifacts back and keeps the newest of a kind', async () => {
    expect(readArtifact(discovery)).toEqual(discovery);
    expect(readArtifact(report)).toEqual(report);
    const store = new InMemoryArtifactStore();
    await store.append('run-1', discovery);
    await store.append('run-1', report);
    expect((await store.latest('run-1', 'research-discovery'))?.provider).toBe('duckduckgo');
    expect((await store.latest('run-1', 'research-report'))?.gate.evidenceComplete).toBe(true);
  });

  it('refuses a malformed research artifact instead of resuming a guess', () => {
    expect(readArtifact({ ...discovery, candidates: [{ url: 1 }] })).toBeNull();
    expect(readArtifact({ ...discovery, mode: 'guess' })).toBeNull();
    expect(readArtifact({ ...discovery, sources: [{ id: 'x' }] })).toBeNull();
    expect(readArtifact({ ...report, findings: [{ title: 'x' }] })).toBeNull();
    expect(readArtifact({ ...report, sources: [{ ...report.sources[0], outcome: 'maybe' }] })).toBeNull();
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

  it('keeps the selected context on a build and rejects a malformed one', () => {
    const withContext = { ...build, context: CONTEXT };
    expect(readArtifact(withContext)).toEqual(withContext);
    expect(readArtifact({ ...withContext, context: { ...CONTEXT, policy: 7 } })).toBeNull();
    expect(readArtifact({ ...withContext, context: { ...CONTEXT, included: [{}] } })).toBeNull();
    expect(
      readArtifact({ ...withContext, qaContext: { ...CONTEXT, stage: 'qa' } }),
    ).toMatchObject({ qaContext: { stage: 'qa' } });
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
