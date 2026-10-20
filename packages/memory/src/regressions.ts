import type { KnowledgeItem } from './lifecycle.js';

/**
 * Regression intelligence, **as analysis only**: where recorded failures cluster. The agent path records
 * each rejected revision as negative knowledge whose provenance names the files the candidate wrote and the
 * checks it failed. Grouped, they say which files keep failing, which tests keep catching it, and where a
 * failure had no test to catch it.
 *
 * What it never does: run a test, change a check, or block a change. A recommendation is a report for a
 * person, like the approval patterns. A file that failed often is not proof it is fragile, since the
 * failures may share one cause. Exported interfaces are not recorded, so nothing here groups by them.
 */

export interface FileHotspot {
  path: string;
  failures: number;
  /** The checks that failed alongside a change to this file, most frequent first. */
  tests: { name: string; failures: number }[];
  /** Failures touching this file in which no check failed: a reviewer rejected it, and no test caught it. */
  untested: number;
  lastSeen: string;
}

export interface TestHotspot {
  name: string;
  failures: number;
  /** The files changed when this check failed, in path order. */
  files: string[];
}

export interface TestRecommendation {
  path: string;
  /** Run these first when the file changes; empty when a test is missing rather than known. */
  tests: string[];
  reason: string;
}

export interface FailureAnalysis {
  /** Live failure items read: not deprecated, not superseded. */
  failuresRead: number;
  /** Of those, how many name no file: recorded before files were, or by a path that names none. */
  withoutFiles: number;
  byFile: FileHotspot[];
  byTest: TestHotspot[];
  recommendations: TestRecommendation[];
  notes: string[];
}

/** The fewest failures touching a file before it earns a recommendation rather than a mention. */
export const DEFAULT_MIN_FAILURES = 2;

function isLiveFailure(item: KnowledgeItem): boolean {
  return item.failure !== null && !item.deprecated && item.supersededBy === null;
}

function counted(names: Iterable<string>): { name: string; failures: number }[] {
  const counts = new Map<string, number>();
  for (const name of names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, failures]) => ({ name, failures }))
    .sort((a, b) => b.failures - a.failures || (a.name < b.name ? -1 : 1));
}

export function analyzeFailures(
  items: readonly KnowledgeItem[],
  options: { minFailures?: number } = {},
): FailureAnalysis {
  const minFailures = options.minFailures ?? DEFAULT_MIN_FAILURES;
  const failures = items.filter(isLiveFailure);
  const filesOf = (item: KnowledgeItem): string[] => [...new Set(item.provenance.files ?? [])];
  const testsOf = (item: KnowledgeItem): string[] => [...new Set(item.provenance.tests ?? [])];

  const byPath = new Map<string, KnowledgeItem[]>();
  const byName = new Map<string, KnowledgeItem[]>();
  for (const item of failures) {
    for (const path of filesOf(item)) {
      byPath.set(path, [...(byPath.get(path) ?? []), item]);
    }
    for (const name of testsOf(item)) {
      byName.set(name, [...(byName.get(name) ?? []), item]);
    }
  }

  const byFile: FileHotspot[] = [...byPath]
    .map(([path, touching]) => ({
      path,
      failures: touching.length,
      tests: counted(touching.flatMap(testsOf)),
      untested: touching.filter((item) => testsOf(item).length === 0).length,
      lastSeen: touching
        .map((item) => item.provenance.date)
        .reduce((latest, date) => (date > latest ? date : latest)),
    }))
    .sort((a, b) => b.failures - a.failures || (a.path < b.path ? -1 : 1));

  const byTest: TestHotspot[] = [...byName]
    .map(([name, caught]) => ({
      name,
      failures: caught.length,
      files: [...new Set(caught.flatMap(filesOf))].sort(),
    }))
    .sort((a, b) => b.failures - a.failures || (a.name < b.name ? -1 : 1));

  const recommendations: TestRecommendation[] = [];
  for (const hotspot of byFile.filter((entry) => entry.failures >= minFailures)) {
    if (hotspot.tests.length > 0) {
      recommendations.push({
        path: hotspot.path,
        tests: hotspot.tests.map((test) => test.name),
        reason:
          `${String(hotspot.failures)} rejected change(s) touched ${hotspot.path}; these checks failed with ` +
          'them, so they are the first to run when it changes',
      });
    }
    if (hotspot.untested > 0) {
      recommendations.push({
        path: hotspot.path,
        tests: [],
        reason:
          `${String(hotspot.untested)} rejected change(s) touched ${hotspot.path} with every check passing: ` +
          'a reviewer found what no test does, so a regression test is missing',
      });
    }
  }

  const withoutFiles = failures.filter((item) => filesOf(item).length === 0).length;
  const notes: string[] = [];
  if (withoutFiles > 0) {
    notes.push(
      `${String(withoutFiles)} failure(s) name no file and are counted only by test: recorded before ` +
        'failures named their files, or by a path that names none',
    );
  }
  const below = byFile.filter((entry) => entry.failures < minFailures).length;
  if (below > 0) {
    notes.push(
      `${String(below)} file(s) failed fewer than ${String(minFailures)} times and get no recommendation`,
    );
  }

  return {
    failuresRead: failures.length,
    withoutFiles,
    byFile,
    byTest,
    recommendations,
    notes,
  };
}
