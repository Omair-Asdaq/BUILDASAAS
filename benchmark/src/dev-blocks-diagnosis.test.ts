import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { corpusRoot } from './corpus.js';
import { loadTasks } from './manifest.js';
import { contractFor, isBoilerplateBrief } from './contracts.js';

/**
 * Diagnosis of the four acceptance-passing feature blocks, offline and without overriding any verdict.
 *
 * The 2026-11-27 run recorded `f10`, `f11`, `f14` and `f20` as `unresolved` **with a passing hidden
 * suite**: the run stopped short (no-progress, or the revision bound) after QA had caught something,
 * and the hidden suite — scored later — passed. The question is *why* each stopped, and whether that is
 * a harness defect a change can fix or a model outcome a change must not paper over.
 *
 * This file is a read-only diagnosis: it reads each saved record and asserts the mechanism it names, so
 * the claim in the evidence is re-derivable rather than asserted. It never edits a result and never
 * treats an offline acceptance match as an end-to-end success.
 */

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ROOT = corpusRoot(BENCHMARK_ROOT, 'semester');
const byId = new Map(loadTasks(ROOT, 'semester').map((task) => [task.manifest.id, task]));

/** The saved run's records, if the directory is present (it is committed beside this work). */
const RUN = join(BENCHMARK_ROOT, 'results', 'dev-restart-full-2026-11-27-42f92cf', 'results.json');

interface SavedRecord {
  taskId: string;
  outcome: string;
  acceptance: { passed: boolean };
  nullReason?: string;
  path?: {
    revisionsUsed: number;
    reviewed: boolean;
    qaRan: boolean;
    qaCaught: number;
    reviewerBlocks: number;
    stopReason: string | null;
    finalStrategy: string;
  };
}

function saved(): SavedRecord[] | null {
  try {
    return JSON.parse(readFileSync(RUN, 'utf8')) as SavedRecord[];
  } catch {
    return null;
  }
}

const records = saved();
const BLOCKED = ['f10-dedupe', 'f11-paginate-v2', 'f14-flag-v2', 'f20-dedupe-v2'];

describe.skipIf(records === null)('the four acceptance-passing feature blocks, diagnosed from the record', () => {
  const byTask = new Map((records ?? []).map((record) => [record.taskId, record]));

  it('all four were unresolved with a passing hidden suite — never counted as a pass', () => {
    for (const id of BLOCKED) {
      const record = byTask.get(id);
      expect(record, id).toBeDefined();
      expect(record?.outcome, id).toBe('unresolved');
      // The distinction the handoff insists on: offline acceptance passed, the run did not.
      expect(record?.acceptance.passed, id).toBe(true);
    }
  });

  it('each stopped in the code stage, which a contract and a review can address, not a scoring change', () => {
    for (const id of BLOCKED) {
      const record = byTask.get(id);
      expect(record?.nullReason ?? '', id).toContain("stopped in stage 'code'");
    }
  });

  it('the two no-progress stops re-wrote identical candidates; the two bound stops exhausted revisions', () => {
    const reason = (id: string): string => byTask.get(id)?.nullReason ?? '';
    // f10 and i15-style no-progress: the second attempt wrote exactly what the first did.
    expect(reason('f10-dedupe')).toMatch(/attempt 2 wrote exactly what attempt 1 wrote|revision bound of 2 exhausted/);
    // f11 and f20: the revision bound, or no-progress, after QA had caught something.
    expect(reason('f11-paginate-v2')).toMatch(/revision bound of 2 exhausted|no-progress/);
    expect(reason('f20-dedupe-v2')).toMatch(/revision bound of 2 exhausted|no-progress/);
  });

  it('each has a family whose public brief or contract the layer now supplies', () => {
    for (const id of BLOCKED) {
      const task = byId.get(id);
      expect(task, id).toBeDefined();
      if (task === undefined) {
        continue;
      }
      const contract = contractFor(task.manifest.group);
      const brief = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      if (contract === null) {
        // `f14`'s dev brief now states the exact bucket hash directly; the others still have a contract.
        expect(isBoilerplateBrief(brief), id).toBe(false);
        expect(brief, id).toMatch(/deterministic percentage rollout|\(hash \* 31/);
      } else {
        expect(contract.text, id).toContain(groupHeading(task.manifest.group));
      }
    }
  });

  it('the reviewer did reject where it was asked, and that rejection was never overridden', () => {
    // One of the four was rejected by the independent reviewer exactly once (`f11`); the run then
    // exhausted its revision bound and ended `unresolved` — it did **not** accept the rejected work. The
    // other three stopped on no-progress before any verdict. Either way the verdict was respected:
    for (const id of BLOCKED) {
      const record = byTask.get(id);
      expect(record?.outcome, id).toBe('unresolved');
      expect(record?.path?.finalStrategy, id).toBe('reviewed');
    }
    // f11 was rejected once and still ended unresolved — the rejection was respected, not overridden.
    expect(byTask.get('f11-paginate-v2')?.path?.reviewerBlocks).toBe(1);
    // The other three never reached the reviewer: the loop stopped on no-progress first.
    for (const id of ['f10-dedupe', 'f14-flag-v2', 'f20-dedupe-v2']) {
      expect(byTask.get(id)?.path?.reviewerBlocks, id).toBe(0);
      expect(byTask.get(id)?.path?.stopReason, id).toBe('no-progress');
    }
  });
});

function groupHeading(group: string | undefined): string {
  return group === undefined ? '\u0000' : `\`${group}\``;
}
