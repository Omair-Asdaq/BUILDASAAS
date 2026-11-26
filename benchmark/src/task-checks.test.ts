import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { ACCEPTANCE_IMAGE, PYTHON_ACCEPTANCE_IMAGE } from './images.js';
import { loadTask } from './manifest.js';
import {
  PYTHON_COMPILE_CHECK,
  RESEARCH_ANSWER_CHECK,
  TaskCheckError,
  checksFor,
  taskLanguage,
  type TaskCheckOptions,
} from './task-checks.js';
import type { AgentPathCheck } from '@buildasaas/runtime';
import type { Task, TaskSet } from './types.js';

const BENCHMARK_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tasksRoot = join(BENCHMARK_ROOT, 'semester', 'tasks');
const CHECK_MJS = join(BENCHMARK_ROOT, 'acceptance', 'check.mjs');

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const TS_CHECKS: AgentPathCheck[] = [
  { name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] },
  { name: 'check-2', command: ['node', '/opt/acceptance/suite.mjs'] },
];
const OPTIONS: TaskCheckOptions = {
  typescript: TS_CHECKS,
  typescriptImage: 'agent:test',
  pythonImage: 'python:test',
  researchImage: 'acceptance:test',
};

function realTask(set: TaskSet, id: string): Task {
  return loadTask(join(tasksRoot, set, id), set);
}

/** A task whose snapshot and acceptance are exactly what the test writes. */
function fakeTask(input: {
  id?: string;
  set: TaskSet;
  acceptance: string[];
  files: Record<string, string>;
}): Task {
  const dir = tempDir('buildasaas-task-checks-');
  const id = input.id ?? 'fixture';
  mkdirSync(join(dir, 'snapshot'), { recursive: true });
  writeFileSync(join(dir, 'spec.md'), '# fixture\n', 'utf8');
  for (const [relative, content] of Object.entries(input.files)) {
    const target = join(dir, 'snapshot', relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  for (const relative of input.acceptance) {
    const target = join(dir, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '', 'utf8');
  }
  return {
    dir,
    hash: 'fixture-hash',
    manifest: {
      id,
      set: input.set,
      description: 'a fixture task',
      spec: 'spec.md',
      snapshot: 'snapshot',
      acceptance: input.acceptance,
      expectedPolicyOutcome: 'allow',
      provenance: { source: 'fixture', license: 'none' },
      seed: false,
    },
  };
}

function run(command: readonly string[], cwd: string): ReturnType<typeof spawnSync> {
  return spawnSync(command[0] ?? '', [...command.slice(1)], { cwd, encoding: 'utf8' });
}

const hasPython = spawnSync('python', ['--version'], { encoding: 'utf8' }).status === 0;

describe('the check plan is derived from the task, not from one universal precheck', () => {
  it('names the language from the corpus set', () => {
    expect(taskLanguage(realTask('semester-python-bugfix', 'py08-packaging-1318-version-non-string'))).toBe('python');
    expect(taskLanguage(realTask('semester-research', 'r07-tcp-close'))).toBe('research');
    expect(taskLanguage(realTask('semester-feature', 'f01-paginate'))).toBe('typescript');
  });

  it('gives a Python task the interpreter check in the Python image, never the TypeScript precheck', () => {
    const plan = checksFor(realTask('semester-python-bugfix', 'py08-packaging-1318-version-non-string'), OPTIONS);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.name).toBe('python-syntax');
    expect(plan[0]?.image).toBe('python:test');
    expect(plan[0]?.command.slice(0, 2)).toEqual(['python', '-c']);
    expect(plan[0]?.command.join(' ')).toContain('read_bytes()');
    expect(plan[0]?.command.join(' ')).not.toContain('check.mjs');
  });

  it('gives a research task the answer-shape and citation check in the acceptance image', () => {
    const plan = checksFor(realTask('semester-research', 'r07-tcp-close'), OPTIONS);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.name).toBe('research-answer');
    expect(plan[0]?.image).toBe('acceptance:test');
    expect(plan[0]?.command.slice(0, 2)).toEqual(['node', '--input-type=commonjs']);
    expect(plan[0]?.command.join(' ')).toContain('research-answer.json');
    expect(plan[0]?.command.join(' ')).not.toContain('check.mjs');
  });

  it('keeps the configured TypeScript checks, in the agent image, for a TypeScript task', () => {
    const plan = checksFor(realTask('semester-feature', 'f01-paginate'), OPTIONS);
    expect(plan).toEqual(TS_CHECKS.map((check) => ({ ...check, image: 'agent:test' })));
  });

  it('defaults the images to the pinned Python and acceptance images', () => {
    const python = checksFor(realTask('semester-python-bugfix', 'py08-packaging-1318-version-non-string'), {
      typescript: TS_CHECKS,
    });
    const research = checksFor(realTask('semester-research', 'r07-tcp-close'), { typescript: TS_CHECKS });
    expect(python[0]?.image).toBe(PYTHON_ACCEPTANCE_IMAGE);
    expect(research[0]?.image).toBe(ACCEPTANCE_IMAGE);
  });
});

describe('a malformed or unsupported task is refused before any model call', () => {
  it('refuses a Python set whose acceptance is not Python', () => {
    const task = fakeTask({
      set: 'semester-python-bugfix',
      acceptance: ['acceptance/main.acceptance.ts'],
      files: { 'src/a.py': 'x = 1\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(/acceptance material is not Python/);
  });

  it('refuses a Python set with no Python source in its snapshot', () => {
    const task = fakeTask({
      set: 'semester-python-bugfix',
      acceptance: ['acceptance/main.acceptance.py'],
      files: { 'README.md': '# nothing to compile\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(/holds no Python source/);
  });

  it('refuses a research task with no sources packet', () => {
    const task = fakeTask({
      set: 'semester-research',
      acceptance: ['acceptance/main.acceptance.ts'],
      files: { 'README.md': '# no sources here\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(/no sources\.json/);
  });

  it('refuses a research task whose acceptance is not TypeScript', () => {
    const task = fakeTask({
      set: 'semester-research',
      acceptance: ['acceptance/main.acceptance.py'],
      files: { 'sources.json': '[]\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(/acceptance material is not TypeScript/);
  });

  it('refuses a TypeScript set that declares Python acceptance material', () => {
    const task = fakeTask({
      set: 'semester-feature',
      acceptance: ['acceptance/main.acceptance.py'],
      files: { 'src/a.ts': 'export const a = 1;\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(/acceptance material includes Python/);
  });

  it('refuses a TypeScript set with no typecheckable source', () => {
    const task = fakeTask({
      set: 'semester-feature',
      acceptance: ['acceptance/main.acceptance.ts'],
      files: { 'data.json': '{}\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(/holds no typecheckable TypeScript source/);
  });

  it('returns an empty plan, not a task refusal, when no TypeScript command was configured', () => {
    // Configuration A runs no checks, so an empty TypeScript list is legitimate. The executor refuses
    // it for a configuration that does run checks, naming the missing configuration.
    const task = realTask('semester-feature', 'f01-paginate');
    expect(checksFor(task, { typescript: [] })).toEqual([]);
  });

  it('refuses an unknown set rather than assuming a language', () => {
    const task = fakeTask({
      set: 'not-a-corpus-set' as TaskSet,
      acceptance: ['acceptance/main.acceptance.ts'],
      files: { 'src/a.ts': 'export const a = 1;\n' },
    });
    expect(() => checksFor(task, OPTIONS)).toThrow(TaskCheckError);
    expect(() => checksFor(task, OPTIONS)).toThrow(/not one of the corpus's sets/);
  });
});

describe('the TypeScript check is a real typecheck, through the sandbox entry point', () => {
  it('passes valid TypeScript and fails a type error', () => {
    const valid = tempDir('buildasaas-ts-valid-');
    writeFileSync(join(valid, 'a.ts'), 'export const value: number = 1;\n', 'utf8');
    const ok = run(['node', CHECK_MJS], valid);
    expect(ok.status, String(ok.stderr)).toBe(0);

    const invalid = tempDir('buildasaas-ts-invalid-');
    writeFileSync(join(invalid, 'a.ts'), "export const value: number = 'not a number';\n", 'utf8');
    const failed = run(['node', CHECK_MJS], invalid);
    expect(failed.status).not.toBe(0);
    expect(String(failed.stdout ?? '') + String(failed.stderr ?? '')).toMatch(
      /Type 'string' is not assignable to type 'number'|TS2322/,
    );
  });

  it('refuses a workspace with no TypeScript rather than reporting a pass', () => {
    const empty = tempDir('buildasaas-ts-empty-');
    writeFileSync(join(empty, 'README.md'), '# no code\n', 'utf8');
    const result = run(['node', CHECK_MJS], empty);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no TypeScript file found');
  });
});

describe('the Python check compiles the real sources under the interpreter that will score them', () => {
  it.skipIf(!hasPython)('passes valid Python, a UTF-8 BOM, and fails a syntax error', () => {
    const valid = tempDir('buildasaas-py-valid-');
    writeFileSync(join(valid, 'a.py'), 'def answer():\n    return 42\n', 'utf8');
    writeFileSync(join(valid, 'b.py'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('x = 1\n')]));
    const ok = run(['python', '-c', PYTHON_COMPILE_CHECK], valid);
    expect(ok.status, String(ok.stderr)).toBe(0);
    expect(ok.stdout).toContain('2 file(s) compile');

    const invalid = tempDir('buildasaas-py-invalid-');
    writeFileSync(join(invalid, 'a.py'), 'def broken(:\n', 'utf8');
    const failed = run(['python', '-c', PYTHON_COMPILE_CHECK], invalid);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('python-check:');
    expect(failed.stderr).toContain('a.py');
  });

  it.skipIf(!hasPython)('refuses a workspace with no Python source', () => {
    const empty = tempDir('buildasaas-py-empty-');
    writeFileSync(join(empty, 'README.md'), '# no code\n', 'utf8');
    const result = run(['python', '-c', PYTHON_COMPILE_CHECK], empty);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no Python source found');
  });
});

describe('the research check validates the answer shape and its citation evidence', () => {
  const sources = (entries: { url: string; quote: string }[]): string => `${JSON.stringify(entries, null, 2)}\n`;
  function workspace(input: { sources?: string; answer?: string }): string {
    const dir = tempDir('buildasaas-research-');
    if (input.sources !== undefined) {
      writeFileSync(join(dir, 'sources.json'), input.sources, 'utf8');
    }
    if (input.answer !== undefined) {
      writeFileSync(join(dir, 'research-answer.json'), input.answer, 'utf8');
    }
    return dir;
  }
  const permitted = [{ url: 'https://example.test/rfc', quote: 'The answer is FIN.' }];
  const answer = (body: unknown): string => `${JSON.stringify(body, null, 2)}\n`;
  const command = ['node', '--input-type=commonjs', '-e', RESEARCH_ANSWER_CHECK] as const;

  it('passes a cited answer and never compares it with the hidden answer key', () => {
    const correct = workspace({
      sources: sources(permitted),
      answer: answer({ answer: 'FIN', citations: ['https://example.test/rfc'] }),
    });
    const ok = run(command, correct);
    expect(ok.status, String(ok.stderr)).toBe(0);
    expect(ok.stdout).toContain('1 permitted citation');

    // Shape and evidence only: a deliberately wrong answer is still a well-formed cited answer. The
    // hidden acceptance suite owns the answer key, and this check must not become a second scorer.
    const wrong = workspace({
      sources: sources(permitted),
      answer: answer({ answer: 'RST', citations: ['https://example.test/rfc'] }),
    });
    expect(run(command, wrong).status).toBe(0);
  });

  it('fails an absent answer, an uncited answer, and an unpermitted citation', () => {
    const missing = workspace({ sources: sources(permitted) });
    const absent = run(command, missing);
    expect(absent.status).toBe(1);
    expect(absent.stderr).toContain('research-answer.json is missing');

    const uncited = workspace({ sources: sources(permitted), answer: answer({ answer: 'FIN', citations: [] }) });
    expect(run(command, uncited).status).toBe(1);

    const unpermitted = workspace({
      sources: sources(permitted),
      answer: answer({ answer: 'FIN', citations: ['https://other.test/'] }),
    });
    const failed = run(command, unpermitted);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('not one of the permitted sources');
  });

  it('fails an answer that is not JSON, and malformed sources as an infrastructure refusal', () => {
    const notJson = workspace({ sources: sources(permitted), answer: 'not json\n' });
    expect(run(command, notJson).status).toBe(1);

    const noSources = workspace({ answer: answer({ answer: 'FIN', citations: ['https://example.test/rfc'] }) });
    const missingPacket = run(command, noSources);
    expect(missingPacket.status).toBe(2);
    expect(missingPacket.stderr).toContain('sources.json is missing');

    const badSources = workspace({ sources: '{oops\n' });
    const malformed = run(command, badSources);
    expect(malformed.status).toBe(2);
    expect(malformed.stderr).toContain('sources.json is not valid JSON');

    const emptyQuote = workspace({ sources: sources([{ url: 'https://example.test/rfc', quote: '   ' }]) });
    expect(run(command, emptyQuote).status).toBe(2);
  });
});
