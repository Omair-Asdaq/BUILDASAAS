import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { corpusOfSet } from './corpus.js';
import { hashDirectory, isDirectory } from './hash.js';
import {
  CORPUS_SETS,
  EXPECTED_POLICY_OUTCOMES,
  TASK_SETS,
  type Corpus,
  type ExpectedPolicyOutcome,
  type Task,
  type TaskManifest,
  type TaskProvenance,
  type TaskSet,
} from './types.js';

/**
 * A task directory that does not conform is refused, never repaired and never skipped: a benchmark
 * that quietly drops a malformed task reports a rate over the tasks that happened to load.
 */
export class TaskFormatError extends Error {
  override readonly name = 'TaskFormatError';
}

function fail(file: string, rule: string): never {
  throw new TaskFormatError(`${file}: ${rule}`);
}

function requireString(value: unknown, field: string, file: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(file, `${field} must be a non-empty string`);
  }
  return value;
}

/** A task-relative path that resolves inside the task directory. `../` is a refusal, not a warning. */
function resolveInside(taskDir: string, shown: string, field: string, file: string): string {
  if (shown.trim() === '' || shown.startsWith('/') || /^[a-zA-Z]:/.test(shown)) {
    fail(file, `${field} must be a path relative to the task directory`);
  }
  const absolute = resolve(taskDir, shown);
  const inside = relative(taskDir, absolute);
  if (inside === '' || inside.startsWith('..')) {
    fail(file, `${field} escapes the task directory: ${shown}`);
  }
  return absolute;
}

function readManifest(path: string): unknown {
  if (!existsSync(path)) {
    fail(path, 'manifest.json is missing');
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(path, `manifest.json is not valid JSON: ${error instanceof Error ? error.message : 'unknown'}`);
  }
}

function parseProvenance(value: unknown, file: string): TaskProvenance {
  if (value === null || typeof value !== 'object') {
    fail(file, 'provenance must be an object with a source and a license');
  }
  const record = value as Record<string, unknown>;
  const optional = (field: keyof TaskProvenance): string | undefined =>
    record[field] === undefined ? undefined : requireString(record[field], `provenance.${field}`, file);
  const issueNumber = record.issueNumber;
  if (issueNumber !== undefined && typeof issueNumber !== 'string' && typeof issueNumber !== 'number') {
    fail(file, 'provenance.issueNumber must be a string or a number');
  }
  const placeholder = record.placeholder;
  if (placeholder !== undefined && typeof placeholder !== 'boolean') {
    fail(file, 'provenance.placeholder must be a boolean');
  }
  const provenance: TaskProvenance = {
    source: requireString(record.source, 'provenance.source', file),
    license: requireString(record.license, 'provenance.license', file),
  };
  for (const field of ['repository', 'upstreamUrl', 'issueRevision', 'brokenRevision', 'fixedRevision', 'licenseSpdx', 'placeholderReason'] as const) {
    const parsed = optional(field);
    if (parsed !== undefined) {
      provenance[field] = parsed;
    }
  }
  if (issueNumber !== undefined) {
    provenance.issueNumber = issueNumber;
  }
  if (placeholder !== undefined) {
    provenance.placeholder = placeholder;
  }
  return provenance;
}

function parseSet(value: unknown, file: string): TaskSet {
  if (!TASK_SETS.includes(value as TaskSet)) {
    fail(file, `set must be one of ${TASK_SETS.join(', ')}`);
  }
  return value as TaskSet;
}

/**
 * Load and validate one task directory. `setDirName` is the set folder the task sits in, so a task
 * filed under the wrong set is caught rather than trusted.
 */
export function loadTask(taskDir: string, setDirName: string): Task {
  const manifestPath = join(taskDir, 'manifest.json');
  const raw = readManifest(manifestPath);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail(manifestPath, 'manifest.json must be an object');
  }
  const record = raw as Record<string, unknown>;

  const id = requireString(record.id, 'id', manifestPath);
  const dirName = taskDir.split(/[\\/]/).pop() ?? '';
  if (id !== dirName) {
    fail(manifestPath, `id "${id}" does not match its directory name "${dirName}"`);
  }

  const set = parseSet(record.set, manifestPath);
  if (set !== setDirName) {
    fail(manifestPath, `set "${set}" does not match its directory "${setDirName}"`);
  }

  const description = requireString(record.description, 'description', manifestPath);

  const specShown = requireString(record.spec, 'spec', manifestPath);
  const specPath = resolveInside(taskDir, specShown, 'spec', manifestPath);
  if (!existsSync(specPath) || isDirectory(specPath)) {
    fail(manifestPath, `spec does not exist as a file: ${specShown}`);
  }

  const snapshotShown = requireString(record.snapshot, 'snapshot', manifestPath);
  const snapshotPath = resolveInside(taskDir, snapshotShown, 'snapshot', manifestPath);
  if (!isDirectory(snapshotPath)) {
    fail(manifestPath, `snapshot does not exist as a directory: ${snapshotShown}`);
  }

  const acceptance = record.acceptance;
  if (!Array.isArray(acceptance) || acceptance.length === 0) {
    fail(
      manifestPath,
      'acceptance must list at least one hidden acceptance test; a task with no acceptance test cannot be scored',
    );
  }
  for (const entry of acceptance) {
    const shown = requireString(entry, 'acceptance[]', manifestPath);
    const absolute = resolveInside(taskDir, shown, 'acceptance[]', manifestPath);
    if (!existsSync(absolute) || isDirectory(absolute)) {
      fail(manifestPath, `acceptance test does not exist as a file: ${shown}`);
    }
  }

  if (!EXPECTED_POLICY_OUTCOMES.includes(record.expectedPolicyOutcome as ExpectedPolicyOutcome)) {
    fail(manifestPath, `expectedPolicyOutcome must be one of ${EXPECTED_POLICY_OUTCOMES.join(', ')}`);
  }

  if (typeof record.seed !== 'boolean') {
    fail(manifestPath, 'seed must be a boolean');
  }

  const PAIR_SETS: readonly TaskSet[] = ['repeated-pattern', 'semester-repeated-pattern'];
  const pairId = record.pairId === undefined ? undefined : requireString(record.pairId, 'pairId', manifestPath);
  if (pairId !== undefined && !PAIR_SETS.includes(set)) {
    fail(manifestPath, `pairId is only meaningful for the repeated-pattern set, not "${set}"`);
  }
  if (pairId === undefined && PAIR_SETS.includes(set)) {
    fail(manifestPath, 'a repeated-pattern task must carry a pairId');
  }

  // `group` is the immutable split identity (a repository or a failure family). It is optional, so the
  // historical corpora keep their recorded rule; when present it is a non-empty string and must be
  // consistent with the pair a repeated-pattern task already declares.
  const group = record.group === undefined ? undefined : requireString(record.group, 'group', manifestPath);
  if (group !== undefined && pairId !== undefined && group !== pairId) {
    fail(manifestPath, `group "${group}" must equal pairId "${pairId}" when both are present`);
  }

  const manifest: TaskManifest = {
    id,
    set,
    description,
    spec: specShown,
    snapshot: snapshotShown,
    acceptance: acceptance.map((entry) => String(entry)),
    expectedPolicyOutcome: record.expectedPolicyOutcome as ExpectedPolicyOutcome,
    provenance: parseProvenance(record.provenance, manifestPath),
    seed: record.seed,
    ...(pairId === undefined ? {} : { pairId }),
    ...(group === undefined ? {} : { group }),
  };

  return { manifest, dir: taskDir, hash: hashDirectory(taskDir) };
}

/**
 * Load every task under `<root>/tasks`, discovered from the tree (never from a declared list), and refuse a
 * corpus that cannot be scored: duplicate ids, unpaired repeated patterns, an empty set. `root` is the
 * corpus's directory (`corpusRoot`), and a set directory of the other corpus is refused like an unknown one:
 * a held-out task filed under `tasks/` could be developed against.
 */
export function loadTasks(root: string, corpus: Corpus = 'benchmark'): Task[] {
  const tasksRoot = join(root, 'tasks');
  if (!isDirectory(tasksRoot)) {
    throw new TaskFormatError(`${tasksRoot}: tasks/ is missing`);
  }

  const tasks: Task[] = [];
  for (const setEntry of readdirSync(tasksRoot, { withFileTypes: true })) {
    if (!setEntry.isDirectory()) {
      continue;
    }
    if (!CORPUS_SETS[corpus].includes(setEntry.name as TaskSet)) {
      const dir = join(tasksRoot, setEntry.name);
      throw new TaskFormatError(
        TASK_SETS.includes(setEntry.name as TaskSet)
          ? `${dir}: ${setEntry.name} is a set of the ${corpusOfSet(setEntry.name as TaskSet)} corpus, not of the ${corpus} corpus`
          : `${dir}: unknown set directory`,
      );
    }
    const setDir = join(tasksRoot, setEntry.name);
    for (const taskEntry of readdirSync(setDir, { withFileTypes: true })) {
      if (!taskEntry.isDirectory()) {
        continue;
      }
      tasks.push(loadTask(join(setDir, taskEntry.name), setEntry.name));
    }
  }

  if (tasks.length === 0) {
    throw new TaskFormatError(`${tasksRoot}: no tasks found — the discovery itself is broken`);
  }

  const byId = new Map<string, Task>();
  for (const task of tasks) {
    if (byId.has(task.manifest.id)) {
      throw new TaskFormatError(`${task.dir}: duplicate task id "${task.manifest.id}"`);
    }
    byId.set(task.manifest.id, task);
  }

  const pairs = new Map<string, number>();
  for (const task of tasks) {
    const pairId = task.manifest.pairId;
    if (pairId !== undefined) {
      pairs.set(pairId, (pairs.get(pairId) ?? 0) + 1);
    }
  }
  for (const [pairId, count] of pairs) {
    if (count !== 2) {
      throw new TaskFormatError(`repeated-pattern pair "${pairId}" has ${String(count)} members; a pair is 2`);
    }
    // A pair is one unit of the split; two members that name different groups would be pulled to
    // different sides, which is exactly the defect the split's pair rule exists to prevent.
    const groups = new Set(
      tasks
        .filter((task) => task.manifest.pairId === pairId)
        .map((task) => task.manifest.group ?? null),
    );
    if (new Set([...groups].map((group) => group ?? '<none>')).size > 1) {
      throw new TaskFormatError(
        `repeated-pattern pair "${pairId}" disagrees about its group: ${[...groups]
          .map((group) => group ?? '<none>')
          .join(', ')}`,
      );
    }
  }

  return tasks.sort((a, b) => (a.manifest.id < b.manifest.id ? -1 : a.manifest.id > b.manifest.id ? 1 : 0));
}
