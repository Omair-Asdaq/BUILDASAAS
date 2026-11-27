import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { corpusRoot } from './corpus.js';
import {
  DEFAULT_PYTHON_IMAGE,
  InterpreterError,
  PYTHON_312_IMAGE,
  pythonImageFor,
  pythonImageForTask,
  requiredPythonMinor,
  usesPep695,
} from './interpreters.js';
import { loadTasks } from './manifest.js';
import { acceptanceRunsFor } from './live-executor.js';
import { checksFor } from './task-checks.js';

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const root = corpusRoot(BENCHMARK_ROOT, 'semester');
const tasks = loadTasks(root, 'semester');
const python = tasks.filter((task) => task.manifest.set === 'semester-python-bugfix');

describe('a Python task runs on the interpreter its hidden suite needs', () => {
  it('detects PEP 695 and nothing ordinary', () => {
    expect(usesPep695('class Node[T1](BaseModel):\n    val: T1')).toBe(true);
    expect(usesPep695('def identity[T](value: T) -> T: ...')).toBe(true);
    expect(usesPep695('type Alias[T] = list[T]')).toBe(true);
    // Not PEP 695: an ordinary generic, a subscript in a return type, a list literal at line start.
    expect(usesPep695('class Node(BaseModel, Generic[T1]):\n    val: T1')).toBe(false);
    expect(usesPep695('def f(x: list[int]) -> int:\n    return x[0]')).toBe(false);
  });

  it('declares 3.12 for the one fixture whose suite cannot be parsed on 3.11, and 3.11 for the rest', () => {
    const twelve = python.filter(
      (task) =>
        requiredPythonMinor(task.manifest.id, task.manifest.set, readHidden(task)) === 12,
    );
    expect(twelve.map((task) => task.manifest.id)).toEqual(['py37-pydantic-14021-pep695-mutual-generics']);
    for (const task of python.filter((entry) => !twelve.includes(entry))) {
      expect(requiredPythonMinor(task.manifest.id, task.manifest.set, readHidden(task)), task.manifest.id).toBe(11);
    }
  });

  it('refuses a PEP 695 suite with no declaration rather than scoring it on 3.11', () => {
    expect(() => requiredPythonMinor('py99-invented', 'semester-python-bugfix', 'class X[T]: ...')).toThrow(
      InterpreterError,
    );
    expect(() => requiredPythonMinor('py99-invented', 'semester-python-bugfix', 'class X[T]: ...')).toThrow(
      /no interpreter is declared/,
    );
  });

  it('maps a declared minor to a pinned image and refuses an unknown one', () => {
    expect(pythonImageFor(11)).toBe(DEFAULT_PYTHON_IMAGE);
    expect(pythonImageFor(12)).toBe(PYTHON_312_IMAGE);
    expect(() => pythonImageFor(13 as unknown as 12)).toThrow(/no pinned Python image/);
  });

  it('uses the same image for the during-run precheck and the hidden acceptance', () => {
    // This is the whole point: a passing precheck must mean something about the acceptance that follows.
    for (const task of python) {
      const hidden = readHidden(task);
      const check = checksFor(task, { typescript: [] })[0];
      const run = acceptanceRunsFor(task, { acceptanceCommand: [] })[0];
      expect(check?.image, task.manifest.id).toBeDefined();
      expect(run?.image, task.manifest.id).toBeDefined();
      expect(check?.image, task.manifest.id).toBe(run?.image);
      expect(check?.image, task.manifest.id).toBe(
        pythonImageForTask(task.manifest.id, task.manifest.set, hidden),
      );
    }
  });

  it('leaves the default image for every task that does not need 3.12', () => {
    for (const task of python.filter((entry) => entry.manifest.id !== 'py37-pydantic-14021-pep695-mutual-generics')) {
      expect(acceptanceRunsFor(task, { acceptanceCommand: [] })[0]?.image, task.manifest.id).toBe(
        DEFAULT_PYTHON_IMAGE,
      );
    }
  });

  it('lets an operator-pinned image still win', () => {
    const task = python.find((entry) => entry.manifest.id === 'py37-pydantic-14021-pep695-mutual-generics');
    if (task === undefined) {
      throw new Error('py37 is missing');
    }
    const run = acceptanceRunsFor(task, {
      acceptanceCommand: [],
      pythonAcceptanceImage: 'pinned@sha256:abc',
    })[0];
    expect(run?.image).toBe('pinned@sha256:abc');
  });
});

function readHidden(task: { manifest: { acceptance: readonly string[] }; dir: string }): string {
  return task.manifest.acceptance
    .filter((entry) => entry.toLowerCase().endsWith('.py'))
    .map((entry) => readFileSync(join(task.dir, entry), 'utf8'))
    .join('\n');
}
