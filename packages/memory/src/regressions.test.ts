import { describe, expect, it } from 'vitest';

import { MemoryGovernor } from './governor.js';
import { InMemoryKnowledgeStore } from './knowledge-store.js';
import type { KnowledgeItem } from './lifecycle.js';
import { analyzeFailures } from './regressions.js';

const at = '2026-10-20T00:00:00.000Z';

/** Records one rejected revision the way the agent path does, and returns every item the store holds. */
async function failures(
  entries: { statement: string; files?: string[]; tests?: string[]; date?: string }[],
): Promise<KnowledgeItem[]> {
  const store = new InMemoryKnowledgeStore();
  const memory = new MemoryGovernor({ store, now: () => Date.parse(at) });
  for (const entry of entries) {
    await memory.observe({
      kind: 'failure',
      statement: entry.statement,
      topic: 'agent-path/revision',
      scope: 'project',
      projectId: 'p1',
      confidence: 0.4,
      provenance: {
        source: 'agent-path:family-a',
        date: entry.date ?? at,
        projectId: 'p1',
        ...(entry.files === undefined ? {} : { files: entry.files }),
        ...(entry.tests === undefined ? {} : { tests: entry.tests }),
        verificationStatus: 'unverified',
      },
      failure: {
        problem: 'the candidate did not clear verification before the revision bound',
        attempt: entry.statement,
        result: 'failed',
        rootCause: 'tests did not pass',
        conditions: 'run r',
        alternativeThatWorked: null,
        evidence: [],
      },
      at,
    });
  }
  return store.allItems();
}

describe('regression intelligence', () => {
  it('ranks files by the failures that touched them, with the checks that caught them', async () => {
    const analysis = analyzeFailures(
      await failures([
        { statement: 'rejected one', files: ['src/cart.ts', 'src/tax.ts'], tests: ['tax.test'] },
        {
          statement: 'rejected two',
          files: ['src/cart.ts'],
          tests: ['cart.test', 'tax.test'],
          date: '2026-10-21T00:00:00.000Z',
        },
        { statement: 'rejected three', files: ['src/cart.ts'], tests: ['cart.test'] },
      ]),
    );
    expect(analysis.failuresRead).toBe(3);
    expect(analysis.byFile[0]).toEqual({
      path: 'src/cart.ts',
      failures: 3,
      tests: [
        { name: 'cart.test', failures: 2 },
        { name: 'tax.test', failures: 2 },
      ],
      untested: 0,
      lastSeen: '2026-10-21T00:00:00.000Z',
    });
    expect(analysis.byTest.find((test) => test.name === 'tax.test')?.files).toEqual([
      'src/cart.ts',
      'src/tax.ts',
    ]);
    expect(analysis.recommendations).toEqual([
      {
        path: 'src/cart.ts',
        tests: ['cart.test', 'tax.test'],
        reason: expect.stringMatching(/3 rejected change\(s\) touched src\/cart\.ts/) as string,
      },
    ]);
    // src/tax.ts failed once: mentioned, not recommended.
    expect(analysis.notes).toContain(
      '1 file(s) failed fewer than 2 times and get no recommendation',
    );
  });

  it('names a file whose failures no check caught as missing a regression test', async () => {
    const analysis = analyzeFailures(
      await failures([
        { statement: 'reviewer rejected one', files: ['src/auth.ts'], tests: [] },
        { statement: 'reviewer rejected two', files: ['src/auth.ts'], tests: [] },
      ]),
    );
    expect(analysis.byFile[0]?.untested).toBe(2);
    expect(analysis.recommendations).toEqual([
      {
        path: 'src/auth.ts',
        tests: [],
        reason: expect.stringMatching(/a regression test is missing/) as string,
      },
    ]);
  });

  it('counts a failure recorded before failures named their files, and says so', async () => {
    const analysis = analyzeFailures(await failures([{ statement: 'old rejection' }]));
    expect(analysis.failuresRead).toBe(1);
    expect(analysis.withoutFiles).toBe(1);
    expect(analysis.byFile).toEqual([]);
    expect(analysis.notes[0]).toMatch(/1 failure\(s\) name no file/);
  });

  it('reads only live failures: a deprecated or superseded one is history, not a hotspot', async () => {
    const [live, gone, replaced] = await failures([
      { statement: 'live', files: ['src/a.ts'] },
      { statement: 'gone', files: ['src/a.ts'] },
      { statement: 'replaced', files: ['src/a.ts'] },
    ]);
    if (live === undefined || gone === undefined || replaced === undefined) {
      throw new Error('the fixture recorded fewer than three failures');
    }
    const analysis = analyzeFailures([
      live,
      { ...gone, deprecated: true },
      { ...replaced, supersededBy: live.id },
    ]);
    expect(analysis.failuresRead).toBe(1);
    expect(analysis.byFile[0]?.failures).toBe(1);
  });
});
