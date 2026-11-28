import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';

import type { AgentPathCheck } from '@buildasaas/runtime';

import { ACCEPTANCE_IMAGE } from './images.js';
import { pythonImageForTask } from './interpreters.js';
import { TASK_SETS, type Task, type TaskSet } from './types.js';

/**
 * The during-run checks are **task-aware**, not one universal precheck.
 *
 * The development campaign discovered why: one `LIVE_AGENT_CHECKS` list — the TypeScript typecheck —
 * was applied to every task. A Python or research workspace holds no TypeScript, so `check.mjs`
 * exited 2 ("no TypeScript file found"), every code attempt failed the checks, and the revision bound
 * was exhausted before the hidden acceptance suite — which then passed — was ever consulted. Seven
 * correct candidates were recorded `unresolved` for a harness reason, not a model reason.
 *
 * The plan is derived from the task's own manifest and corpus metadata:
 *
 *   - a TypeScript set typechecks its own sources with the configured TypeScript checks;
 *   - `semester-python-bugfix` compiles every Python source under the Python acceptance image, so the
 *     interpreter is the one the hidden suite uses;
 *   - `semester-research` checks the answer's shape and that every citation is a permitted source with
 *     quoted evidence. It never sees the answer key: the answer itself is the hidden suite's job.
 *
 * A task whose manifest does not match its set, whose acceptance material is an unsupported language,
 * or whose snapshot lacks the source its set requires is refused **before any model call**. A check
 * that cannot be constructed is a failed run with an infrastructure diagnostic, never a skip or a pass.
 */
export class TaskCheckError extends Error {
  override readonly name = 'TaskCheckError';
}

export type TaskLanguage = 'typescript' | 'python' | 'research';

export interface TaskCheckOptions {
  /** The TypeScript check commands (`LIVE_AGENT_CHECKS`). Used by TypeScript tasks only. */
  typescript: readonly AgentPathCheck[];
  /** The image the TypeScript checks run in. Defaults to the acceptance image. */
  typescriptImage?: string;
  /** The image a Python check runs in (`LIVE_PYTHON_ACCEPTANCE_IMAGE`). */
  pythonImage?: string;
  /** The image the research check runs in: the acceptance image, which has node. */
  researchImage?: string;
}

/**
 * Compile every Python source file with the interpreter's own parser, in memory.
 *
 * Bytes, not decoded text: `compile(bytes)` applies PEP 263 and strips a UTF-8 BOM exactly as
 * `python file.py` does. Reading with `encoding='utf-8'` and passing `str` keeps a leading U+FEFF,
 * which is a `SyntaxError` — measured on `py20`'s vendored `pydantic/__init__.py`, whose BOM the real
 * interpreter accepts. Nothing is imported, so a module's side effects cannot decide the check.
 */
export const PYTHON_COMPILE_CHECK = `import pathlib, sys

files = [p for p in pathlib.Path('.').rglob('*.py') if '__pycache__' not in p.parts and p.is_file()]
if not files:
    print('python-check: no Python source found in the workspace; refusing to report a pass', file=sys.stderr)
    sys.exit(2)

errors = []
for p in files:
    try:
        compile(p.read_bytes(), str(p), 'exec')
    except (SyntaxError, ValueError) as e:
        line = getattr(e, 'lineno', None)
        message = getattr(e, 'msg', None) or str(e)
        errors.append(f'{p}:{line if line is not None else "?"}: {message}')

if errors:
    print('python-check: ' + '; '.join(errors), file=sys.stderr)
    sys.exit(1)

print(f'python-check: {len(files)} file(s) compile')

import unittest

suite = unittest.TestLoader().discover('.', pattern='test_*.py')
if suite.countTestCases() > 0:
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        sys.exit(1)`;

/**
 * Check the research answer's shape and its citation evidence, offline.
 *
 * `sources.json` is the task's permitted packet and `research-answer.json` is what the run wrote beside
 * it. The check refuses an absent, malformed or uncited answer, a citation that is not a permitted
 * source, and a packet entry without a quoted claim. It deliberately does **not** compare the answer
 * with the answer key: that key is hidden, and the scorer owns it.
 *
 * Exit 0 is a pass, 1 is a failed check (the workspace's answer), 2 is a malformed task packet.
 */
export const RESEARCH_ANSWER_CHECK = `const fs = require('node:fs');
const path = require('node:path');

const here = process.cwd();
const sourcesPath = path.join(here, 'sources.json');
const answerPath = path.join(here, 'research-answer.json');
const fail = (code, message) => {
  console.error('research-check: ' + message);
  process.exit(code);
};

if (!fs.existsSync(sourcesPath)) {
  fail(2, 'sources.json is missing from the workspace; the task packet is malformed');
}
let sources;
try {
  sources = JSON.parse(fs.readFileSync(sourcesPath, 'utf8'));
} catch (error) {
  fail(2, 'sources.json is not valid JSON: ' + error.message);
}
if (!Array.isArray(sources) || sources.length === 0) {
  fail(2, 'sources.json must be a non-empty array of {url, quote} entries');
}
const permitted = new Map();
for (const [index, source] of sources.entries()) {
  if (
    source === null ||
    typeof source !== 'object' ||
    typeof source.url !== 'string' ||
    source.url.trim() === '' ||
    typeof source.quote !== 'string' ||
    source.quote.trim() === ''
  ) {
    fail(2, 'sources.json[' + String(index) + '] must have a non-empty url and quote');
  }
  if (permitted.has(source.url)) {
    fail(2, 'sources.json names ' + source.url + ' more than once');
  }
  permitted.set(source.url, source.quote);
}

if (!fs.existsSync(answerPath)) {
  fail(1, 'research-answer.json is missing; an uncited answer is not accepted');
}
let answer;
try {
  answer = JSON.parse(fs.readFileSync(answerPath, 'utf8'));
} catch (error) {
  fail(1, 'research-answer.json is not valid JSON: ' + error.message);
}
if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) {
  fail(1, 'research-answer.json must be an object');
}
if (typeof answer.answer !== 'string' || answer.answer.trim() === '') {
  fail(1, 'research-answer.json has no non-empty answer');
}
if (!Array.isArray(answer.citations) || answer.citations.length === 0) {
  fail(1, 'research-answer.json has no citations; an uncited answer is not accepted');
}
for (const citation of answer.citations) {
  if (typeof citation !== 'string' || citation.trim() === '') {
    fail(1, 'research-answer.json citations must be non-empty strings');
  }
  if (!permitted.has(citation)) {
    fail(1, 'citation ' + citation + ' is not one of the permitted sources in sources.json');
  }
}
const unquoted = answer.citations.filter((citation) => (permitted.get(citation) ?? '').trim() === '');
if (unquoted.length > 0) {
  fail(1, 'a cited source has no quoted evidence: ' + unquoted.join(', '));
}
console.log(
  'research: answer ' + JSON.stringify(answer.answer) + ' with ' + String(answer.citations.length) + ' permitted citation(s)',
);
process.exit(0);`;

const PYTHON_SET: TaskSet = 'semester-python-bugfix';
const RESEARCH_SET: TaskSet = 'semester-research';

/** The set a task belongs to decides the check it gets; an unknown set is refused, never assumed. */
export function taskLanguage(task: Task): TaskLanguage {
  const set = task.manifest.set;
  if (!TASK_SETS.includes(set)) {
    throw new TaskCheckError(
      `task ${task.manifest.id}: set '${String(set)}' is not one of the corpus's sets; refusing to assume a language`,
    );
  }
  if (set === PYTHON_SET) {
    return 'python';
  }
  if (set === RESEARCH_SET) {
    return 'research';
  }
  return 'typescript';
}

function extensionOf(path: string): string {
  return extname(path).toLowerCase();
}

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts']);

function isTsAcceptance(path: string): boolean {
  return TS_EXTENSIONS.has(extensionOf(path));
}

function isPyAcceptance(path: string): boolean {
  return extensionOf(path) === '.py';
}

/** Every file below `dir`, skipping build output and dot directories — the same walk the checks use. */
function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

/** `check.mjs`'s own rule: a declaration file is not product code, and a QA test is not typechecked. */
function isTypecheckable(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? '';
  return name.endsWith('.ts') && !name.endsWith('.d.ts') && !name.endsWith('.acceptance.ts');
}

function requireAcceptance(
  task: Task,
  language: TaskLanguage,
  accepts: (path: string) => boolean,
  expected: string,
): void {
  const wrong = task.manifest.acceptance.filter((path) => !accepts(path));
  if (wrong.length > 0) {
    throw new TaskCheckError(
      `task ${task.manifest.id} is ${language} but its acceptance material is ${expected}: ` +
        `${wrong.join(', ')}; refusing an unsupported mix`,
    );
  }
}

function snapshotFiles(task: Task): string[] {
  const snapshot = join(task.dir, task.manifest.snapshot);
  if (!existsSync(snapshot)) {
    throw new TaskCheckError(`task ${task.manifest.id}: snapshot directory '${task.manifest.snapshot}' does not exist`);
  }
  return listFiles(snapshot);
}

/**
 * The hidden suite's source, joined, so the interpreter declaration can see a PEP 695 construct. Read
 * only to choose an interpreter; the slash-form `main.acceptance.py`.
 */
function hiddenPythonSource(task: Task): string {
  return task.manifest.acceptance
    .filter((entry) => extensionOf(entry) === '.py')
    .map((entry) => readFileSync(join(task.dir, entry), 'utf8'))
    .join('\n');
}

/**
 * The checks one task runs, at every stage that runs checks. A malformed or unsupported task is a
 * refusal here, before a workspace or a model call exists.
 */
export function checksFor(task: Task, options: TaskCheckOptions): AgentPathCheck[] {
  const language = taskLanguage(task);
  const files = snapshotFiles(task);
  const shownSnapshot = task.manifest.snapshot;

  if (language === 'python') {
    requireAcceptance(task, language, isPyAcceptance, 'not Python');
    const sources = files.filter((path) => extensionOf(path) === '.py');
    if (sources.length === 0) {
      throw new TaskCheckError(
        `task ${task.manifest.id} is a Python set but its snapshot '${shownSnapshot}' holds no Python source; ` +
          'a check that cannot run is not a pass',
      );
    }
    return [
      {
        name: 'python-syntax',
        // The interpreter is chosen from the task's **declared** need, not a single default: a fixture
        // whose hidden suite is PEP 695 cannot be parsed by 3.11, and running its precheck on 3.11 while
        // scoring on 3.12 would make a passing precheck say nothing about the acceptance that follows.
        // One declaration drives both this check and the scorer (`pythonImageForTask`).
        image: options.pythonImage ?? pythonImageForTask(task.manifest.id, task.manifest.set, hiddenPythonSource(task)),
        command: ['python', '-c', PYTHON_COMPILE_CHECK],
      },
    ];
  }

  if (language === 'research') {
    requireAcceptance(task, language, isTsAcceptance, 'not TypeScript');
    if (!existsSync(join(task.dir, task.manifest.snapshot, 'sources.json'))) {
      throw new TaskCheckError(
        `task ${task.manifest.id} is a research task but its snapshot has no sources.json; ` +
          'there is no permitted-source packet to check a citation against',
      );
    }
    return [
      {
        name: 'research-answer',
        image: options.researchImage ?? ACCEPTANCE_IMAGE,
        command: ['node', '--input-type=commonjs', '-e', RESEARCH_ANSWER_CHECK],
      },
    ];
  }

  if (task.manifest.acceptance.some(isPyAcceptance)) {
    throw new TaskCheckError(
      `task ${task.manifest.id} is TypeScript but its acceptance material includes Python: ` +
        `${task.manifest.acceptance.filter(isPyAcceptance).join(', ')}; refusing an unsupported mix`,
    );
  }
  requireAcceptance(task, language, isTsAcceptance, 'not TypeScript');
  if (!files.some(isTypecheckable)) {
    throw new TaskCheckError(
      `task ${task.manifest.id} is a TypeScript set but its snapshot '${shownSnapshot}' holds no ` +
        'typecheckable TypeScript source; a check that cannot run is not a pass',
    );
  }
  // No configured TypeScript command is not a task defect: configuration A runs no checks at all, and a
  // caller may legitimately pass none. The executor refuses an empty plan for a configuration that does
  // run checks, naming the missing configuration, before any model call.
  return options.typescript.map((check) => ({
    ...check,
    ...(check.image === undefined && options.typescriptImage !== undefined
      ? { image: options.typescriptImage }
      : {}),
  }));
}
