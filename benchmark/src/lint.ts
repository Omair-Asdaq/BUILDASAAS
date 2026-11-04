import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { importedSpecifiers } from './acceptance-fixtures.js';
import { loadTasks } from './manifest.js';
import { computeSplit } from './split.js';
import { EXPECTED_POLICY_OUTCOMES, SET_PLAN, TASK_SETS, type TaskSet } from './types.js';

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
  | 'large-repo-below-rule';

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
export const MULTI_FILE_RULE: SizeRule = {
  minSourceFiles: 8,
  minSourceLines: 500,
  minChangedFiles: 3,
  minVisibleTests: 10,
};

/**
 * The pre-registered design rule of the `large-repo` set, as far as files can show it (points 1-3 of its
 * rule in docs/EVALUATION-BENCHMARK.md): 25 or more source files holding 3,000 to 5,000 non-blank lines, a
 * reference that changes or adds 6 or more of them, 20 or more visible tests and 15 or more hidden ones.
 */
export const LARGE_REPO_RULE: SizeRule = {
  minSourceFiles: 25,
  minSourceLines: 3_000,
  maxSourceLines: 5_000,
  minChangedFiles: 6,
  minVisibleTests: 20,
  minHiddenTests: 15,
};

/** The counts a set's design rule asks of a task. */
export interface SizeRule {
  minSourceFiles: number;
  minSourceLines: number;
  maxSourceLines?: number;
  minChangedFiles: number;
  minVisibleTests: number;
  minHiddenTests?: number;
}

/** A TypeScript source file: not a test, a hidden suite or a declaration file. */
function isSource(file: string): boolean {
  return file.endsWith('.ts') && !/\.(test|acceptance|d)\.ts$/.test(file);
}

const normalized = (text: string | null): string | null => (text === null ? null : text.replace(/\r\n/g, '\n'));

/** The `it(`/`test(` calls in a set of files. */
function countTests(files: readonly string[]): number {
  return files.reduce((total, file) => total + ((readText(file) ?? '').match(/\b(?:it|test)\(/g) ?? []).length, 0);
}

/** Every way a `multi-file` task falls short of the rule; empty when it meets it. */
export function multiFileShortfalls(taskDir: string, snapshotDir: string): string[] {
  return sizeShortfalls(taskDir, snapshotDir, MULTI_FILE_RULE);
}

/** Every way a `large-repo` task falls short of the rule; empty when it meets it. */
export function largeRepoShortfalls(taskDir: string, snapshotDir: string): string[] {
  return sizeShortfalls(taskDir, snapshotDir, LARGE_REPO_RULE);
}

function sizeShortfalls(taskDir: string, snapshotDir: string, rule: SizeRule): string[] {
  const snapshotFiles = filesUnder(snapshotDir);
  const sources = snapshotFiles.filter(isSource);
  const lines = sources.reduce(
    (total, file) => total + (readText(file) ?? '').split(/\r?\n/).filter((line) => line.trim() !== '').length,
    0,
  );
  const tests = countTests(snapshotFiles.filter((file) => file.endsWith('.test.ts')));
  const hidden = countTests(filesUnder(join(taskDir, 'acceptance')).filter((file) => file.endsWith('.ts')));
  const referenceDir = join(taskDir, 'reference');
  const changed = filesUnder(referenceDir)
    .filter(isSource)
    .filter((file) => normalized(readText(join(snapshotDir, relative(referenceDir, file)))) !== normalized(readText(file)))
    .length;

  const shortfalls: string[] = [];
  if (sources.length < rule.minSourceFiles) {
    shortfalls.push(
      `the snapshot has ${String(sources.length)} source file(s) outside its tests; the rule asks for ` +
        `at least ${String(rule.minSourceFiles)}`,
    );
  }
  if (lines < rule.minSourceLines) {
    shortfalls.push(
      `the snapshot's source files hold ${String(lines)} non-blank line(s); the rule asks for at least ` +
        String(rule.minSourceLines),
    );
  }
  if (rule.maxSourceLines !== undefined && lines > rule.maxSourceLines) {
    shortfalls.push(
      `the snapshot's source files hold ${String(lines)} non-blank line(s); the rule asks for at most ` +
        String(rule.maxSourceLines),
    );
  }
  if (changed < rule.minChangedFiles) {
    shortfalls.push(
      `the reference changes or adds ${String(changed)} source file(s); the rule asks for at least ` +
        String(rule.minChangedFiles),
    );
  }
  if (tests < rule.minVisibleTests) {
    shortfalls.push(
      `the snapshot's own *.test.ts files hold ${String(tests)} test(s); the rule asks for at least ` +
        String(rule.minVisibleTests),
    );
  }
  if (rule.minHiddenTests !== undefined && hidden < rule.minHiddenTests) {
    shortfalls.push(
      `the hidden suite holds ${String(hidden)} test(s); the rule asks for at least ${String(rule.minHiddenTests)}`,
    );
  }
  return shortfalls;
}

interface RawManifest {
  id?: unknown;
  set?: unknown;
  snapshot?: unknown;
  acceptance?: unknown;
  provenance?: { source?: unknown; license?: unknown };
  expectedPolicyOutcome?: unknown;
  pairId?: unknown;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Lint the corpus under `<root>/tasks`. Every rule is a fact about the files, and the shortfall is
 * reported against the planned sizes — a set that is 1 of 10 is not a finished set.
 *
 * `options.split` overrides the computed split. `taskIds` limits which task directories are inspected;
 * a filtered report describes only that selection and does not validate the full corpus.
 */
export function lintCorpus(root: string, options: { split?: { dev: readonly string[] }; taskIds?: readonly string[] } = {}): LintReport {
  const tasksRoot = join(root, 'tasks');
  const problems: LintProblem[] = [];
  const counts = new Map<TaskSet, number>(TASK_SETS.map((set) => [set, 0]));
  const seen = new Map<string, string>();
  const pairs = new Map<string, string[]>();
  const ids: { id: string; set: TaskSet; dir: string; pairId: string | null }[] = [];
  const selected = options.taskIds === undefined ? undefined : new Set(options.taskIds);

  for (const setEntry of existsSync(tasksRoot) ? readdirSync(tasksRoot, { withFileTypes: true }) : []) {
    if (!setEntry.isDirectory() || !TASK_SETS.includes(setEntry.name as TaskSet)) {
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
      if (selected !== undefined && !selected.has(id)) continue;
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
          const reachesSnapshot = importedSpecifiers(acceptanceText).some((specifier) => {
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
      if (set === 'large-repo' && snapshotContained) {
        for (const detail of largeRepoShortfalls(dir, snapshotDir)) {
          problems.push({ rule: 'large-repo-below-rule', taskId: id, detail });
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
  const split = options.split ?? (selected !== undefined ? null : ((): { dev: readonly string[] } | null => {
    try {
      return computeSplit(loadTasks(root));
    } catch {
      return null;
    }
  })());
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

  const sets: SetCount[] = TASK_SETS.map((set) => {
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
