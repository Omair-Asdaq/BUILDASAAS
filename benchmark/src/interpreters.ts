/**
 * Declared interpreter compatibility for the semester corpus's Python tasks.
 *
 * ## The defect this fixes
 *
 * The live scorer runs a Python hidden suite in `PYTHON_ACCEPTANCE_IMAGE` (`python:3.11-slim`). The
 * 2026-11-27 dev run recorded `py37-pydantic-14021-pep695-mutual-generics` as `failed` with a planner
 * truncation, but the deeper reason is structural: its hidden suite uses PEP 695 syntax
 * (`class Node[T1](BaseModel)`) so **Python 3.11 cannot even parse it**, and no candidate could ever
 * pass as scored. Measured directly:
 *
 *     python:3.11-slim  ast.parse(main.acceptance.py)  -> SyntaxError: invalid syntax (line 26)
 *     buildasaas-semester-python:3.12  ast.parse(...)  -> ok
 *
 * The fix is to declare the minimum interpreter a task needs and select the image from that
 * declaration, so candidate prechecks and acceptance run on the **same** interpreter. The declaration
 * lives here rather than in `manifest.json` because a task's `hash` covers its whole directory and
 * `checksums.json` records that hash for both splits; editing a manifest would move every recorded
 * checksum and mutate frozen material.
 *
 * ## Why it fails closed
 *
 * A task that *uses* PEP 695 but is not declared is refused rather than run on 3.11: a syntax the
 * pinned default cannot parse is unmeasurable, and scoring it would record an infrastructure
 * limitation as a model failure. The detection is textual and narrow (`class X[`, `def f[`, `type X[`)
 * because PEP 695 is the only 3.12-only syntax in this corpus; anything broader would misfire.
 */

import { TASK_SETS } from './types.js';

/** The default interpreter image, unchanged: what every Python task ran on before this layer. */
export const DEFAULT_PYTHON_IMAGE = 'python:3.11-slim';

/**
 * The pinned 3.12 image. `benchmark/semester/python-sandbox.Dockerfile` builds it with
 * `--build-arg PYTHON_VERSION=3.12`; `discriminate --corpus semester` uses it for the full gate so the
 * fixtures the default cannot parse are measured rather than skipped.
 */
export const PYTHON_312_IMAGE = 'buildasaas-semester-python:3.12';

/**
 * The interpreter each task needs, by the lowest Python minor version that can parse and run its
 * hidden suite. Absent means `3.11`. Keyed by id because the need is a property of one fixture's test
 * file (a 3.12-only syntax), not of a family.
 */
const REQUIRED_MINOR: Readonly<Record<string, 12>> = {
  'py37-pydantic-14021-pep695-mutual-generics': 12,
};

/** Every valid Python minor this layer knows an image for; anything else is a refusal. */
const KNOWN_MINORS: readonly number[] = [11, 12];

/** The PEP 695 constructs: a generic class, function or type alias with a bracketed type-parameter list. */
const PEP695 = /^\s*(?:class|def|type)\s+[A-Za-z_][A-Za-z0-9_]*\s*\[/m;

export class InterpreterError extends Error {
  override readonly name = 'InterpreterError';
}

/** Whether source (or a hidden suite) uses PEP 695 syntax, which needs Python 3.12. */
export function usesPep695(source: string): boolean {
  return PEP695.test(source);
}

/**
 * The interpreter minor a task is declared to need, or `null` when it is not a Python task (or the
 * corpus has no declaration and the file does not need one). The caller passes the hidden suite's own
 * text so an undeclared 3.12-only fixture is refused rather than silently mis-scored.
 */
export function requiredPythonMinor(taskId: string, set: string, hiddenSource?: string): 11 | 12 | null {
  if (!TASK_SETS.includes(set as (typeof TASK_SETS)[number])) {
    return null;
  }
  if (set !== 'semester-python-bugfix') {
    return null;
  }
  const declared = REQUIRED_MINOR[taskId];
  if (declared !== undefined) {
    return declared;
  }
  if (hiddenSource !== undefined && usesPep695(hiddenSource)) {
    throw new InterpreterError(
      `task ${taskId}: its hidden suite uses PEP 695 syntax, which the pinned 3.11 image cannot parse, ` +
        'but no interpreter is declared for it; refusing to score it as a model failure',
    );
  }
  return 11;
}

/** The image for a declared minor. A minor with no image is a refusal, not a silent default. */
export function pythonImageFor(minor: 11 | 12): string {
  if (!KNOWN_MINORS.includes(minor)) {
    throw new InterpreterError(`no pinned Python image for 3.${String(minor)}`);
  }
  return minor === 12 ? PYTHON_312_IMAGE : DEFAULT_PYTHON_IMAGE;
}

/**
 * The image a task's Python precheck **and** its hidden suite must run in. Used by the task-aware check
 * planner and the scorer, so one declaration drives both; that is what makes a passing precheck mean
 * something about the acceptance that follows it.
 */
export function pythonImageForTask(taskId: string, set: string, hiddenSource?: string): string {
  const minor = requiredPythonMinor(taskId, set, hiddenSource);
  if (minor === null) {
    throw new InterpreterError(`task ${taskId} is not a Python task; it has no Python image`);
  }
  return pythonImageFor(minor);
}
