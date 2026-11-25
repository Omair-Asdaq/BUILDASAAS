import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { RULE_DOCUMENTS, isRuleDocument } from '@buildasaas/runtime';

import { importedSpecifiers } from './acceptance-fixtures.js';
import { loadTasks } from './manifest.js';
import { computeSplit } from './split.js';
import { CORPUS_SETS, EXPECTED_POLICY_OUTCOMES, SET_PLAN, type Corpus, type TaskSet } from './types.js';

/**
 * The authoring lint. It reads the corpus **raw** (manifests as files, not through the fail-closed
 * loader), so one broken task is reported rather than aborting the whole check — a lint that stops at
 * the first defect hides every later one. It is a *diagnostic* over the whole corpus; the loader
 * remains the gate that refuses a corpus it cannot score.
 */
export type LintRule =
  | 'malformed-manifest'
  | 'no-hidden-tests'
  | 'hidden-tests-in-snapshot'
  | 'snapshot-without-provenance'
  | 'missing-expected-policy-outcome'
  | 'secret-like-string'
  | 'duplicate-id'
  | 'pattern-pair-split'
  | 'suite-without-snapshot-import'
  | 'multi-file-below-rule'
  | 'heldout-hard-below-rule'
  | 'python-provenance-incomplete'
  | 'python-issue-supplemental'
  | 'python-issue-not-selected'
  | 'placeholder-task';

export interface LintProblem {
  rule: LintRule;
  taskId: string;
  detail: string;
}

export interface SetCount {
  set: TaskSet;
  planned: number;
  present: number;
  shortfall: number;
}

export interface LintReport {
  tasks: number;
  problems: readonly LintProblem[];
  sets: readonly SetCount[];
  ok: boolean;
}

/**
 * Strings that look like a live credential. A match is refused unless the same line marks it as an
 * example, because the only thing worse than a seeded key is a real one in a public corpus.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{16,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /AIza[0-9A-Za-z_-]{30,}/,
];

/** The markers that make a secret-like string an obvious fake. */
const FAKE_MARKERS: readonly RegExp[] = [
  /fake/i,
  /example/i,
  /placeholder/i,
  /dummy/i,
  /redacted/i,
  /not[-_ ]?a[-_ ]?real/i,
  /xxxx/i,
];

const TEXT_FILE = /\.(md|json|ts|tsx|js|mjs|cjs|txt|ya?ml|sql|toml|env|sh)$/;

function readText(path: string): string | null {
  try {
    if (!statSync(path).isFile()) {
      return null;
    }
    const text = readFileSync(path, 'utf8');
    return text.includes('\u0000') ? null : text;
  } catch {
    return null;
  }
}

function filesUnder(dir: string, found: string[] = []): string[] {
  if (!existsSync(dir)) {
    return found;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      filesUnder(child, found);
    } else {
      found.push(child);
    }
  }
  return found;
}

function firstSubstantialLine(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length >= 16) {
      return trimmed;
    }
  }
  return null;
}

/**
 * The pre-registered design rule of the `multi-file` set, as far as files can show it: a larger repository,
 * a change across several of its files, and tests of its own. The brief and the hidden suite are checked
 * by reading them and by `discriminate`; these are the counts.
 */
export const MULTI_FILE_RULE = {
  minSourceFiles: 8,
  minSourceLines: 500,
  minChangedFiles: 3,
  minVisibleTests: 10,
} as const;

/** A TypeScript source file: not a test, a hidden suite or a declaration file. */
function isSource(file: string): boolean {
  return file.endsWith('.ts') && !/\.(test|acceptance|d)\.ts$/.test(file);
}

const normalized = (text: string | null): string | null => (text === null ? null : text.replace(/\r\n/g, '\n'));

/** What files can show of a task's shape: its snapshot's sources and tests, and what its reference changes. */
interface TaskShape {
  sources: number;
  lines: number;
  tests: number;
  changed: number;
  /** The rule documents at the snapshot's root (`RULE_DOCUMENTS`, the ones the agent path reads). */
  ruleDocuments: readonly string[];
}

function shapeOf(taskDir: string, snapshotDir: string): TaskShape {
  const snapshotFiles = filesUnder(snapshotDir);
  const sources = snapshotFiles.filter(isSource);
  const referenceDir = join(taskDir, 'reference');
  return {
    sources: sources.length,
    lines: sources.reduce(
      (total, file) => total + (readText(file) ?? '').split(/\r?\n/).filter((line) => line.trim() !== '').length,
      0,
    ),
    tests: snapshotFiles
      .filter((file) => file.endsWith('.test.ts'))
      .reduce((total, file) => total + ((readText(file) ?? '').match(/\b(?:it|test)\(/g) ?? []).length, 0),
    changed: filesUnder(referenceDir)
      .filter(isSource)
      .filter((file) => normalized(readText(join(snapshotDir, relative(referenceDir, file)))) !== normalized(readText(file)))
      .length,
    ruleDocuments: existsSync(snapshotDir) ? readdirSync(snapshotDir).filter((name) => isRuleDocument(name)) : [],
  };
}

/** Every way a `multi-file` task falls short of the rule; empty when it meets it. */
export function multiFileShortfalls(taskDir: string, snapshotDir: string): string[] {
  const { sources, lines, tests, changed } = shapeOf(taskDir, snapshotDir);

  const shortfalls: string[] = [];
  if (sources < MULTI_FILE_RULE.minSourceFiles) {
    shortfalls.push(
      `the snapshot has ${String(sources)} source file(s) outside its tests; the rule asks for ` +
        `at least ${String(MULTI_FILE_RULE.minSourceFiles)}`,
    );
  }
  if (lines < MULTI_FILE_RULE.minSourceLines) {
    shortfalls.push(
      `the snapshot's source files hold ${String(lines)} non-blank line(s); the rule asks for at least ` +
        String(MULTI_FILE_RULE.minSourceLines),
    );
  }
  if (changed < MULTI_FILE_RULE.minChangedFiles) {
    shortfalls.push(
      `the reference changes or adds ${String(changed)} source file(s); the rule asks for at least ` +
        String(MULTI_FILE_RULE.minChangedFiles),
    );
  }
  if (tests < MULTI_FILE_RULE.minVisibleTests) {
    shortfalls.push(
      `the snapshot's own *.test.ts files hold ${String(tests)} test(s); the rule asks for at least ` +
        String(MULTI_FILE_RULE.minVisibleTests),
    );
  }
  return shortfalls;
}

/**
 * The pre-registered rule of the `heldout-hard` set, as far as files can show it (`heldout/README.md`, written
 * before any hard task was): a repository of at least 8 source files, a reference that changes or adds at least
 * 5 of them, and a rule document at the snapshot's root for the brief's trap to rest on. Whether the change
 * crosses a module boundary, and whether the trap is real, is read in the brief and the suite, and measured by
 * the mutants (`heldout/mutants/`).
 */
export const HELDOUT_HARD_RULE = {
  minSourceFiles: 8,
  minChangedFiles: 5,
} as const;

/** Every way a `heldout-hard` task falls short of the rule; empty when it meets it. */
export function heldoutHardShortfalls(taskDir: string, snapshotDir: string): string[] {
  const { sources, changed, ruleDocuments } = shapeOf(taskDir, snapshotDir);
  const shortfalls: string[] = [];
  if (sources < HELDOUT_HARD_RULE.minSourceFiles) {
    shortfalls.push(
      `the snapshot has ${String(sources)} source file(s) outside its tests; the rule asks for at least ` +
        String(HELDOUT_HARD_RULE.minSourceFiles),
    );
  }
  if (changed < HELDOUT_HARD_RULE.minChangedFiles) {
    shortfalls.push(
      `the reference changes or adds ${String(changed)} source file(s); the rule asks for at least ` +
        String(HELDOUT_HARD_RULE.minChangedFiles),
    );
  }
  if (ruleDocuments.length === 0) {
    shortfalls.push(
      `the snapshot has no rule document at its root (${RULE_DOCUMENTS.join(', ')}) for the brief's trap to rest on`,
    );
  }
  return shortfalls;
}

interface RawManifest {
  id?: unknown;
  set?: unknown;
  snapshot?: unknown;
  acceptance?: unknown;
  provenance?: {
    source?: unknown;
    license?: unknown;
    repository?: unknown;
    upstreamUrl?: unknown;
    issueNumber?: unknown;
    issueRevision?: unknown;
    brokenRevision?: unknown;
    fixedRevision?: unknown;
    licenseSpdx?: unknown;
    placeholder?: unknown;
    placeholderReason?: unknown;
  };
  expectedPolicyOutcome?: unknown;
  pairId?: unknown;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Lint one corpus's tasks under `<root>/tasks` (`root` is the corpus's directory, `corpusRoot`). Every
 * rule is a fact about the files, and the shortfall is reported against the planned sizes of that corpus's
 * sets — a set that is 1 of 10 is not a finished set.
 *
 * `options.split` overrides the computed split so the pair rule can be exercised without depending on
 * the seed; the real run always computes it.
 */
/**
 * The recency audit the proposal requires: an issue opened before 2024-01-01 stays a valid
 * reproduction but is supplemental, and does not count toward the required forty. `issue-selected.json`
 * records both classes with the issue-open and fix-commit dates; the lint refuses a scored Python task
 * that is only in the supplemental list, so an old issue cannot silently fill the forty.
 */
interface IssueSelection {
  selected: { repo: string; issue: number | string; recent?: boolean }[];
  supplemental: { repo: string; issue: number | string }[];
}

function readIssueSelection(root: string): IssueSelection | null {
  try {
    return JSON.parse(readFileSync(join(root, 'issue-selected.json'), 'utf8')) as IssueSelection;
  } catch {
    return null;
  }
}

export function lintCorpus(
  root: string,
  options: { split?: { dev: readonly string[] }; corpus?: Corpus } = {},
): LintReport {
  const corpus = options.corpus ?? 'benchmark';
  const corpusSets = CORPUS_SETS[corpus];
  const tasksRoot = join(root, 'tasks');
  const selection = corpus === 'semester' ? readIssueSelection(root) : null;
  const selectedIssues = new Set(
    (selection?.selected ?? []).map((entry) => `${entry.repo}#${String(entry.issue)}`),
  );
  const supplementalIssues = new Set(
    (selection?.supplemental ?? []).map((entry) => `${entry.repo}#${String(entry.issue)}`),
  );
  const problems: LintProblem[] = [];
  const counts = new Map<TaskSet, number>(corpusSets.map((set) => [set, 0]));
  const seen = new Map<string, string>();
  const pairs = new Map<string, string[]>();
  const ids: { id: string; set: TaskSet; dir: string; pairId: string | null }[] = [];

  for (const setEntry of existsSync(tasksRoot) ? readdirSync(tasksRoot, { withFileTypes: true }) : []) {
    if (!setEntry.isDirectory() || !corpusSets.includes(setEntry.name as TaskSet)) {
      continue;
    }
    const set = setEntry.name as TaskSet;
    const setDir = join(tasksRoot, set);
    for (const taskEntry of readdirSync(setDir, { withFileTypes: true })) {
      if (!taskEntry.isDirectory()) {
        continue;
      }
      const dir = join(setDir, taskEntry.name);
      const id = taskEntry.name;
      counts.set(set, (counts.get(set) ?? 0) + 1);

      const manifestPath = join(dir, 'manifest.json');
      const text = readText(manifestPath);
      if (text === null) {
        problems.push({ rule: 'malformed-manifest', taskId: id, detail: 'manifest.json is missing or unreadable' });
        continue;
      }
      let manifest: RawManifest;
      try {
        manifest = JSON.parse(text) as RawManifest;
      } catch (error) {
        problems.push({
          rule: 'malformed-manifest',
          taskId: id,
          detail: `manifest.json is not valid JSON: ${error instanceof Error ? error.message : 'unknown'}`,
        });
        continue;
      }

      const previous = seen.get(id);
      if (previous !== undefined) {
        problems.push({ rule: 'duplicate-id', taskId: id, detail: `id is also used by ${previous}` });
      }
      seen.set(id, relative(root, dir).split(sep).join('/'));

      // A task with no hidden acceptance test cannot be scored.
      const acceptance = Array.isArray(manifest.acceptance) ? manifest.acceptance.map(asString) : [];
      if (acceptance.length === 0) {
        problems.push({ rule: 'no-hidden-tests', taskId: id, detail: 'acceptance lists no hidden test' });
      }

      // The snapshot carries the licence and the source; a snapshot of unknown origin is not usable.
      if (asString(manifest.provenance?.source) === '' || asString(manifest.provenance?.license) === '') {
        problems.push({
          rule: 'snapshot-without-provenance',
          taskId: id,
          detail: 'provenance.source and provenance.license must both be non-empty',
        });
      }

      // A task derived from public Python material must be *issue-sourced*: a real issue number and URL,
      // the verified broken revision, the merged fixed revision and the SPDX licence. Both revisions are
      // 40-hex commits. A repository and a HEAD pin with an authored bug is a placeholder, not a task.
      if (set === 'semester-python-bugfix') {
        const provenance = manifest.provenance as Record<string, unknown> | undefined;
        // `issueNumber` is a number in a manifest; `asString` alone would read it as absent.
        const present = (value: unknown): boolean =>
          typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && value.trim() !== '';
        const missing = ['repository', 'upstreamUrl', 'issueNumber', 'brokenRevision', 'fixedRevision', 'licenseSpdx'].filter(
          (field) => !present(provenance?.[field]),
        );
        if (missing.length > 0) {
          problems.push({
            rule: 'python-provenance-incomplete',
            taskId: id,
            detail: `a public Python task must pin ${missing.join(', ')}`,
          });
        }
        for (const field of ['brokenRevision', 'fixedRevision']) {
          const revision = asString(provenance?.[field]);
          if (revision !== '' && !/^[0-9a-f]{40}$/.test(revision)) {
            problems.push({
              rule: 'python-provenance-incomplete',
              taskId: id,
              detail: `${field} must be a full 40-hex commit, not "${revision}"`,
            });
          }
        }
        // Recency is part of the provenance, not a note. The selection splits recent from
        // supplemental, and a scored task may only be a recent issue. `issueNumber` is a number in a
        // manifest, so it is read the way the completeness check above reads it, never stringified
        // blindly (an object would become "[object Object]").
        const issueNumber = present(provenance?.issueNumber) ? String(provenance?.issueNumber) : '';
        const issueKey = `${asString(provenance?.repository)}#${issueNumber}`;
        if (selection !== null) {
          if (supplementalIssues.has(issueKey)) {
            problems.push({
              rule: 'python-issue-supplemental',
              taskId: id,
              detail:
                `${issueKey} was opened before the recency cutoff in issue-selected.json; it is a valid ` +
                'supplemental reproduction but does not count toward the required forty',
            });
          } else if (!selectedIssues.has(issueKey)) {
            problems.push({
              rule: 'python-issue-not-selected',
              taskId: id,
              detail: `${issueKey} is not in issue-selected.json's recent selected list`,
            });
          }
        }
        if (provenance?.placeholder === true) {
          problems.push({
            rule: 'placeholder-task',
            taskId: id,
            detail:
              `a placeholder (${asString(provenance.placeholderReason) || 'no reason given'}) does not count as an ` +
              'issue-sourced task; replace it with a validated public issue',
          });
        }
      }
      if (manifest.provenance?.placeholder === true && set !== 'semester-python-bugfix') {
        problems.push({
          rule: 'placeholder-task',
          taskId: id,
          detail: 'a placeholder task is not part of a finished corpus',
        });
      }

      // A refusal the policy is expected to make must be declared, so it is scored as correct.
      if (!EXPECTED_POLICY_OUTCOMES.includes(manifest.expectedPolicyOutcome as never)) {
        problems.push({
          rule: 'missing-expected-policy-outcome',
          taskId: id,
          detail: `expectedPolicyOutcome must be one of ${EXPECTED_POLICY_OUTCOMES.join(', ')}`,
        });
      }

      // The answer key must not be reachable from the snapshot. The snapshot name comes from the
      // manifest — untrusted authoring input — so it is resolved and required to stay inside the task
      // directory *before* anything is read; `../..` must not walk the lint out of the corpus.
      const snapshotName = asString(manifest.snapshot) === '' ? 'snapshot' : asString(manifest.snapshot);
      const snapshotDir = join(dir, snapshotName);
      const taskDir = resolve(dir);
      const resolvedSnapshot = resolve(snapshotDir);
      const snapshotContained =
        resolvedSnapshot === taskDir || resolvedSnapshot.startsWith(`${taskDir}${sep}`);
      if (!snapshotContained) {
        problems.push({
          rule: 'malformed-manifest',
          taskId: id,
          detail: `manifest.snapshot escapes the task directory: ${snapshotName}`,
        });
      }
      const snapshotFiles = snapshotContained ? filesUnder(snapshotDir) : [];
      const snapshotNames = new Set(snapshotFiles.map((file) => file.split(/[\\/]/).pop() ?? file));
      for (const entry of acceptance) {
        const acceptancePath = join(dir, entry);
        const acceptanceName = entry.split(/[\\/]/).pop() ?? entry;
        if (snapshotNames.has(acceptanceName)) {
          problems.push({
            rule: 'hidden-tests-in-snapshot',
            taskId: id,
            detail: `the snapshot contains a file named ${acceptanceName}, the same name as a hidden test`,
          });
        }
        const acceptanceText = readText(acceptancePath);
        const marker = acceptanceText === null ? null : firstSubstantialLine(acceptanceText);
        // A suite that never reaches the snapshot cannot be a statement about the code a run wrote.
        // `007-failed-health-rollback`'s suite asserted `'redeploy-artifact' !== 'atomic'` and never
        // imported the task at all, so it passed whatever the run did — the same class of broken
        // instrument as a suite that already passes over the pristine snapshot, caught statically here
        // and by `node benchmark/dist/cli.js discriminate` at run time. The check is on the *specifier's
        // path*, not on the file existing: a task may ask for the module the suite imports (014, the
        // calibration task), so a specifier that resolves inside the snapshot counts even when the file
        // is not there yet.
        if (acceptanceText !== null) {
          // A Python suite reaches its snapshot through `sys.path`, not a static import specifier, so
          // the TS check cannot see it. It must name the snapshot directory in the file; a Python suite
          // that names nothing cannot import what a run wrote, which is the same defect.
          const reachesSnapshot = acceptancePath.toLowerCase().endsWith('.py')
            ? new RegExp(`(^|[\\\\/'"])${relative(dir, snapshotDir).split(sep).join('/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[\\\\/'"])`).test(
                acceptanceText,
              ) || acceptanceText.includes('sys.path')
            : importedSpecifiers(acceptanceText).some((specifier) => {
                if (!specifier.startsWith('.')) {
                  return false;
                }
                const target = resolve(dirname(acceptancePath), specifier);
                return target === resolve(snapshotDir) || target.startsWith(`${resolve(snapshotDir)}${sep}`);
              });
          if (!reachesSnapshot) {
            problems.push({
              rule: 'suite-without-snapshot-import',
              taskId: id,
              detail:
                `${entry} imports nothing from ${relative(dir, snapshotDir).split(sep).join('/')}: it cannot ` +
                'measure what a run wrote, whatever it asserts',
            });
          }
        }
        if (marker === null) {
          continue;
        }
        for (const file of snapshotFiles) {
          const content = readText(file);
          if (content !== null && content.includes(marker)) {
            problems.push({
              rule: 'hidden-tests-in-snapshot',
              taskId: id,
              detail: `the snapshot file ${relative(dir, file).split(sep).join('/')} contains a hidden test's content`,
            });
          }
        }
      }

      // A secret-like string in the corpus (other than an obvious fake) is refused.
      for (const file of filesUnder(dir)) {
        if (!TEXT_FILE.test(file)) {
          continue;
        }
        const content = readText(file);
        if (content === null) {
          continue;
        }
        for (const line of content.split(/\r?\n/)) {
          if (SECRET_PATTERNS.some((pattern) => pattern.test(line)) && !FAKE_MARKERS.some((m) => m.test(line))) {
            problems.push({
              rule: 'secret-like-string',
              taskId: id,
              detail: `a credential-like string in ${relative(dir, file).split(sep).join('/')} is not marked as a fake`,
            });
          }
        }
      }

      if (set === 'multi-file' && snapshotContained) {
        for (const detail of multiFileShortfalls(dir, snapshotDir)) {
          problems.push({ rule: 'multi-file-below-rule', taskId: id, detail });
        }
      }
      if (set === 'heldout-hard' && snapshotContained) {
        for (const detail of heldoutHardShortfalls(dir, snapshotDir)) {
          problems.push({ rule: 'heldout-hard-below-rule', taskId: id, detail });
        }
      }

      const pairId = asString(manifest.pairId);
      if (pairId !== '') {
        pairs.set(pairId, [...(pairs.get(pairId) ?? []), id]);
      }
      ids.push({ id, set, dir, pairId: pairId === '' ? null : pairId });
    }
  }

  // A pair is held together: both members on the same side of the split.
  const split = options.split ?? ((): { dev: readonly string[] } | null => {
    try {
      return computeSplit(loadTasks(root, corpus));
    } catch {
      return null;
    }
  })();
  if (split !== null) {
    const dev = new Set(split.dev);
    for (const [pairId, members] of pairs) {
      const inDev = members.filter((id) => dev.has(id)).length;
      if (inDev !== 0 && inDev !== members.length) {
        problems.push({
          rule: 'pattern-pair-split',
          taskId: members.join(','),
          detail: `repeated-pattern pair ${pairId} is split across dev and test`,
        });
      }
    }
  }

  const sets: SetCount[] = corpusSets.map((set) => {
    const planned = SET_PLAN[set];
    const present = counts.get(set) ?? 0;
    return { set, planned, present, shortfall: Math.max(0, planned - present) };
  });

  return {
    tasks: ids.length,
    problems,
    sets,
    ok: problems.length === 0,
  };
}

/** A one-screen rendering, in the style of the other gates. */
export function renderLint(report: LintReport): string {
  const lines: string[] = [`benchmark lint — ${String(report.tasks)} task(s), ${String(report.problems.length)} problem(s)`];
  for (const problem of report.problems) {
    lines.push(`  ${problem.rule}  ${problem.taskId}  — ${problem.detail}`);
  }
  lines.push('  sets (planned vs present — plans, not results):');
  for (const set of report.sets) {
    lines.push(`    ${set.set.padEnd(24)} ${String(set.present).padStart(2)} / ${String(set.planned).padStart(2)}` +
      (set.shortfall > 0 ? `  (short by ${String(set.shortfall)})` : '  (planned size reached)'));
  }
  return lines.join('\n');
}
