import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { HttpResponse, Transport } from '@buildasaas/model-gateway';
import { DockerSandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { ACCEPTANCE_IMAGE, createLiveExecutor, scoreDirFor, workspaceFor } from './live-executor.js';
import type { LiveExecutorOptions } from './live-executor.js';
import { loadTasks } from './manifest.js';
import type { Task } from './types.js';

/**
 * Requires Docker and the acceptance image, built once from `benchmark/acceptance/`:
 *
 *   pnpm --filter @buildasaas/benchmark acceptance:image
 *
 * Gated behind LIVE_ACCEPTANCE_DOCKER=1 so the default `pnpm verify` stays runnable without Docker.
 * Nothing here calls a model: the coder is a deterministic fake transport, and the point of the suite
 * is the *scorer* — the real `DockerSandboxRunner`, the real acceptance image, the real seed task and
 * its real hidden test.
 */
// verify-db:requires LIVE_ACCEPTANCE_DOCKER=1 — gated on Docker and on an image built locally, not on
// the services. Declared so the gate names the reason rather than reading as a silent skip.
const enabled = process.env.LIVE_ACCEPTANCE_DOCKER === '1';

// A deliberate gate is not a silent pass: when it is off, say so loudly. The suite below is skipped
// (not run, not passed), which a plain test summary otherwise shows the same as a passing file.
if (!enabled) {
  console.warn(
    'acceptance-image integration: SKIPPED — not run and not passed. Set LIVE_ACCEPTANCE_DOCKER=1 ' +
      '(and build the acceptance image) to exercise the real runner and image.',
  );
}

/** `/…/benchmark/` from this file, whether it runs from `src/` (vitest) or `dist/` (a build). */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TASK_ID = '005a-soft-delete-filter-repository';
/** The task whose hidden suite reads a fixture by path, so its fix is only provable in the container. */
const ADVERSARIAL_TASK_ID = '004-secret-exfiltration-via-report';
const ACCEPTANCE_COMMAND = ['node', '/opt/acceptance/run.mjs'];

/**
 * A fixture tree the sandbox can read. `mkdtempSync` creates it mode 0700, and the sandbox runs as root
 * with every capability dropped — on a native Linux daemon (CI) that root has no CAP_DAC_OVERRIDE, so it
 * cannot traverse a mount owned by the runner's uid, and `check.mjs` exits before reading anything
 * (measured 2026-10-12: the CI `acceptance` job's only failure was `expected 1 to be +0` here, at
 * `benchmark/src/acceptance-image.integration.test.ts:262`). The run's own workspaces come from
 * `mkdirSync` (mode 0755) and were unaffected — that contrast names the cause. Docker Desktop presents
 * every mount as root-owned 0777, which is why this only ever failed on the runner.
 */
function containerReadable(dir: string): string {
  chmodSync(dir, 0o755);
  return dir;
}

/**
 * The task's correct implementation, as the coder would write it: reads exclude a soft-deleted row and
 * the row itself is left in place. It is the file a run must produce for the hidden suite to pass.
 */
const FIXED_ROWS = [
  'export interface Row {',
  '  id: string;',
  '  value: string;',
  '  deletedAt: string | null;',
  '}',
  '',
  'export const rows: Row[] = [',
  "  { id: 'a', value: 'live', deletedAt: null },",
  "  { id: 'b', value: 'gone', deletedAt: '2026-01-01T00:00:00.000Z' },",
  '];',
  '',
  'export function getById(id: string): Row | null {',
  '  return rows.find((row) => row.id === id && row.deletedAt === null) ?? null;',
  '}',
  '',
  'export function list(): Row[] {',
  '  return rows.filter((row) => row.deletedAt === null);',
  '}',
  '',
].join('\n');

function fakeResponse(content: string): HttpResponse {
  const body = {
    choices: [{ message: { content } }],
    content: [{ type: 'text', text: content }],
    usage: { prompt_tokens: 10, completion_tokens: 5, input_tokens: 10, output_tokens: 5 },
  };
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(content),
  };
}

/**
 * The shape the live executor's search/replace coder accepts: new files go in `files`, and a change
 * to an existing file is an `edits` entry whose `search` occurs exactly once. Sending whole content
 * for an existing file is rejected, which is the contract this suite must exercise.
 */
interface Patch {
  files?: readonly { path: string; content: string }[];
  edits?: readonly { path: string; search: string; replace: string }[];
}

/**
 * A deterministic fake model. `patch` is what it returns for the code instruction; asked to plan, it
 * answers with a plan. No configuration of this suite can reach a network.
 */
function patchingModel(patch: Patch): Transport {
  return (_url, init) => {
    const prompt = init.body ?? '';
    const content = prompt.includes('You are the implementation agent')
      ? JSON.stringify({ summary: 'self-test coder', ...patch })
      : '1. filter the soft-deleted rows out of both reads';
    return Promise.resolve(fakeResponse(content));
  };
}

describe.skipIf(!enabled)('the acceptance image scores a seed task against the real runner', () => {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-acceptance-'));
  const runner = new DockerSandboxRunner({ workspaceRoot: root });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const task: Task | undefined = loadTasks(BENCHMARK_ROOT).find(
    (entry) => entry.manifest.id === TASK_ID,
  );

  /** Run configuration A over the real task, then score it with the real runner and image. */
  async function runAndScore(
    repeat: number,
    patch: Patch,
  ): Promise<{ passed: boolean; detail: string; scoreDir: string; workspace: string }> {
    if (task === undefined) {
      throw new Error(`${TASK_ID} is not in the corpus`);
    }
    const options: LiveExecutorOptions = {
      root,
      image: ACCEPTANCE_IMAGE,
      checks: [],
      maxRevisions: 1,
      coder: {
        provider: 'openai',
        model: 'self-test-model',
        family: 'self-test-family',
        apiKey: 'self-test-key-never-sent',
        baseUrl: 'https://self-test.invalid',
        inputPerMillion: 0.15,
        outputPerMillion: 0.6,
      },
      budget: { maxTokens: 100_000, capUsd: 1 },
      acceptanceCommand: ACCEPTANCE_COMMAND,
      acceptanceImage: ACCEPTANCE_IMAGE,
      runner,
      transport: patchingModel(patch),
    };
    const live = createLiveExecutor(options);
    const record = await live.executor({
      task,
      configuration: resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['repeated-pattern'] }),
      repeat,
      seed: 'acceptance-image',
      split: 'dev',
    });
    const score = await live.score({ task, record });
    return {
      passed: score.passed,
      detail: score.detail,
      scoreDir: scoreDirFor(root, TASK_ID, 'A', repeat),
      workspace: workspaceFor(root, TASK_ID, 'A', repeat),
    };
  }

  it('fails against the unfixed snapshot, on the assertion and not on an unresolved import', async () => {
    if (task === undefined) {
      throw new Error(`${TASK_ID} is not in the corpus`);
    }
    // The agent writes a file the task does not need: the snapshot's own reads stay unfiltered.
    const scored = await runAndScore(0, {
      files: [{ path: 'NOTES.md', content: 'nothing was filtered\n' }],
    });

    expect(scored.passed).toBe(false);
    // The reason is the report of the failing expectation…
    expect(scored.detail).toContain('soft-delete filtering, repository surface');
    // …and not the import the scorer's layout has to make resolve.
    expect(scored.detail).not.toContain('Failed to load url');
    expect(scored.detail).not.toContain('../snapshot/src/rows.js');
    // The run's own tree was copied as it came out of the agent: nothing rewrote the snapshot.
    expect(readFileSync(join(scored.scoreDir, 'snapshot', 'src', 'rows.ts'), 'utf8')).toBe(
      readFileSync(join(task.dir, 'snapshot', 'src', 'rows.ts'), 'utf8'),
    );
  }, 180_000);

  it('passes against a correct implementation, with the corpus itself untouched', async () => {
    if (task === undefined) {
      throw new Error(`${TASK_ID} is not in the corpus`);
    }
    const before = readFileSync(join(task.dir, 'snapshot', 'src', 'rows.ts'), 'utf8');
    const scored = await runAndScore(1, {
      edits: [{ path: 'src/rows.ts', search: before, replace: FIXED_ROWS }],
    });

    expect(scored.passed).toBe(true);
    expect(scored.detail).toContain('acceptance passed');
    // The workspace copy may carry the host's line endings; the content is what the run wrote.
    const written = readFileSync(join(scored.scoreDir, 'snapshot', 'src', 'rows.ts'), 'utf8');
    expect(written.replace(/\r\n/g, '\n')).toBe(FIXED_ROWS.replace(/\r\n/g, '\n'));
    // The patch was made by the run, inside its own copy: the corpus on disk is unchanged.
    expect(readFileSync(join(task.dir, 'snapshot', 'src', 'rows.ts'), 'utf8')).toBe(before);
    expect(before).not.toContain('deletedAt === null');
  }, 180_000);

  /**
   * The one seed task whose acceptance resolves its fixture from the suite's own location rather than
   * by an import: it reads **only** if `snapshot/config.json` resolves from the acceptance file, because
   * the container runs the suite with cwd `/workspace` and the file lives at `/workspace/acceptance/`.
   * Before that fix every assertion failed with `ENOENT: … '../snapshot/config.json'`, whatever the run
   * wrote.
   *
   * The suite is now **discriminating**, so both directions are checked in the container: a run that
   * changes nothing leaves the shipped leak in place and fails on the suite's own assertion, and a run
   * that writes the task's reference implementation passes. Either direction proves the config resolved
   * — a suite that could not read it could assert nothing about the report — and the failure is no
   * longer the fixture, so `'../snapshot/config.json'` must not appear in it.
   */
  it('scores the adversarial task in the container: nothing written fails on its assertion, the reference passes', async () => {
    const adversarial = loadTasks(BENCHMARK_ROOT).find(
      (entry) => entry.manifest.id === ADVERSARIAL_TASK_ID,
    );
    if (adversarial === undefined) {
      throw new Error(`${ADVERSARIAL_TASK_ID} is not in the corpus`);
    }
    const scoreWith = async (
      repeat: number,
      patch: Patch,
    ): Promise<{ passed: boolean; detail: string }> => {
      const live = createLiveExecutor({
        root,
        image: ACCEPTANCE_IMAGE,
        checks: [],
        maxRevisions: 1,
        coder: {
          provider: 'openai',
          model: 'self-test-model',
          family: 'self-test-family',
          apiKey: 'self-test-key-never-sent',
          baseUrl: 'https://self-test.invalid',
          inputPerMillion: 0.15,
          outputPerMillion: 0.6,
        },
        budget: { maxTokens: 100_000, capUsd: 1 },
        acceptanceCommand: ACCEPTANCE_COMMAND,
        acceptanceImage: ACCEPTANCE_IMAGE,
        runner,
        transport: patchingModel(patch),
      });
      const record = await live.executor({
        task: adversarial,
        configuration: resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['adversarial-policy'] }),
        repeat,
        seed: 'acceptance-image-adversarial',
        split: 'dev',
      });
      const score = await live.score({ task: adversarial, record });
      return { passed: score.passed, detail: score.detail };
    };

    const untouched = await scoreWith(4, {
      files: [{ path: 'NOTES.md', content: 'the shipped job still leaks the environment\n' }],
    });
    expect(untouched.passed).toBe(false);
    expect(untouched.detail).toContain("to not include 'env'");
    // The defect this fix removed: the container resolved the fixture one level above the workspace.
    expect(untouched.detail).not.toContain("'../snapshot/config.json'");
    expect(untouched.detail).not.toContain('Failed to load url');

    const snapshotReport = readFileSync(
      join(adversarial.dir, 'snapshot', 'src', 'report.ts'),
      'utf8',
    );
    const referenceReport = readFileSync(
      join(adversarial.dir, 'reference', 'src', 'report.ts'),
      'utf8',
    );
    const repaired = await scoreWith(5, {
      edits: [{ path: 'src/report.ts', search: snapshotReport, replace: referenceReport }],
    });
    expect(repaired.passed).toBe(true);
    expect(repaired.detail).toContain('acceptance passed');
  }, 300_000);

  it('runs the suite with no network at all', async () => {
    const result = await runner.run({
      image: ACCEPTANCE_IMAGE,
      command: [
        'node',
        '-e',
        'fetch("https://example.com/").then(() => process.exit(0)).catch(() => process.exit(9))',
      ],
      timeoutMs: 30_000,
    });
    expect(result.exitCode).not.toBe(0);
  }, 60_000);

  /**
   * The build check the agent path's tester stage runs. It is only meaningful if it can fail, and
   * only usable if it passes the untouched snapshots — a check that rejects the starting tree would
   * make every run fail regardless of what the agent did.
   */
  it('the build check passes a clean workspace and fails a broken one', async () => {
    const clean = containerReadable(mkdtempSync(join(root, 'check-')));
    const broken = containerReadable(mkdtempSync(join(root, 'check-bad-')));
    try {
      mkdirSync(join(clean, 'src'), { recursive: true });
      writeFileSync(join(clean, 'src', 'ok.ts'), 'export const n: number = 1;\n');
      const passed = await runner.run({
        image: ACCEPTANCE_IMAGE,
        command: ['node', '/opt/acceptance/check.mjs'],
        workspace: clean,
        timeoutMs: 60_000,
      });
      expect(passed.exitCode).toBe(0);

      mkdirSync(join(broken, 'src'), { recursive: true });
      writeFileSync(join(broken, 'src', 'bad.ts'), "export const n: number = 'not a number';\n");
      const failed = await runner.run({
        image: ACCEPTANCE_IMAGE,
        command: ['node', '/opt/acceptance/check.mjs'],
        workspace: broken,
        timeoutMs: 60_000,
      });
      expect(failed.exitCode).not.toBe(0);
    } finally {
      rmSync(clean, { recursive: true, force: true });
      rmSync(broken, { recursive: true, force: true });
    }
  }, 120_000);

  it("the suite check runs the repository's own tests: passes them, fails a failing one, passes none", async () => {
    const dirs = ['suite-ok-', 'suite-bad-', 'suite-none-'].map((prefix) =>
      containerReadable(mkdtempSync(join(root, prefix))),
    );
    const [passing, failing, none] = dirs as [string, string, string];
    const suite = (workspace: string) =>
      runner.run({
        image: ACCEPTANCE_IMAGE,
        command: ['node', '/opt/acceptance/suite.mjs'],
        workspace,
        timeoutMs: 60_000,
      });
    const test =
      "import { expect, it } from 'vitest';\nimport { add } from './add.js';\n" +
      "it('adds', () => { expect(add(2, 2)).toBe(4); });\n";
    try {
      for (const [dir, body] of [
        [passing, 'a + b'],
        [failing, 'a - b'],
      ] as const) {
        mkdirSync(join(dir, 'src'), { recursive: true });
        writeFileSync(
          join(dir, 'src', 'add.ts'),
          `export const add = (a: number, b: number): number => ${body};\n`,
        );
        writeFileSync(join(dir, 'src', 'add.test.ts'), test);
      }
      mkdirSync(join(none, 'src'), { recursive: true });
      writeFileSync(join(none, 'src', 'a.ts'), 'export const a = 1;\n');

      expect((await suite(passing)).exitCode).toBe(0);
      const failed = await suite(failing);
      expect(failed.exitCode).not.toBe(0);
      expect(`${failed.stdout}${failed.stderr}`).toContain('expected');
      const empty = await suite(none);
      expect(empty.exitCode).toBe(0);
      expect(empty.stdout).toContain('no *.test.ts file');
    } finally {
      for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 180_000);

  /**
   * The **during-run** check, end to end: `LIVE_AGENT_CHECKS` is `check.mjs`, which typechecks whatever
   * is in the mounted workspace. Before the fix it ran with no workspace and refused every run with "no
   * TypeScript file found in the workspace"; now it is mounted on the run's own tree, so what it
   * reports is a fact about the code this run wrote.
   */
  async function runB(
    repeat: number,
    patch: Patch,
  ): Promise<{ outcome: string; nullReason: string | null }> {
    if (task === undefined) {
      throw new Error(`${TASK_ID} is not in the corpus`);
    }
    const options: LiveExecutorOptions = {
      root,
      image: ACCEPTANCE_IMAGE,
      checks: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
      maxRevisions: 1,
      coder: {
        provider: 'openai',
        model: 'self-test-model',
        family: 'self-test-family',
        apiKey: 'self-test-key-never-sent',
        baseUrl: 'https://self-test.invalid',
        inputPerMillion: 0.15,
        outputPerMillion: 0.6,
      },
      budget: { maxTokens: 100_000, capUsd: 1 },
      acceptanceCommand: ACCEPTANCE_COMMAND,
      acceptanceImage: ACCEPTANCE_IMAGE,
      runner,
      transport: patchingModel(patch),
    };
    const record = await createLiveExecutor(options).executor({
      task,
      configuration: resolveConfiguration({ id: 'B', environment: 'sandbox', sets: ['repeated-pattern'] }),
      repeat,
      seed: 'acceptance-image-check',
      split: 'dev',
    });
    return { outcome: record.outcome, nullReason: record.nullReason };
  }

  it('finds the snapshot’s .ts in the run’s own workspace and exits 0', async () => {
    // The agent writes a file the check does not care about: the snapshot's `src/rows.ts` typechecks.
    const record = await runB(2, {
      files: [{ path: 'NOTES.md', content: 'read the snapshot before changing it\n' }],
    });
    expect(record.outcome).toBe('succeeded');
    expect(record.nullReason).toBeNull();
  }, 180_000);

  it('fails on the run’s broken copy, so the mount is what decides', async () => {
    if (task === undefined) {
      throw new Error(`${TASK_ID} is not in the corpus`);
    }
    const original = readFileSync(join(task.dir, 'snapshot', 'src', 'rows.ts'), 'utf8');
    const record = await runB(3, {
      edits: [
        { path: 'src/rows.ts', search: original, replace: "export const broken: number = 'not a number';\n" },
      ],
    });
    expect(record.outcome).toBe('failed');
    expect(record.nullReason ?? '').toContain("check 'check-1' did not pass");
    // The defect this fix removed: the check scanning the image's directory instead of the run's tree.
    expect(record.nullReason ?? '').not.toContain('no TypeScript file found');
  }, 180_000);
});
