import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HttpResponse, Transport } from '@buildasaas/model-gateway';
import type { RouterRules } from '@buildasaas/runtime';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import {
  BOILERPLATE_MARKER,
  CONTRACT_HEADING,
  CONTRACT_VERSION,
} from './contracts.js';
import {
  createLiveExecutor,
  isContractScope,
  usesContractLayer,
} from './live-executor.js';
import type { LiveExecutorOptions } from './live-executor.js';
import { loadTasks } from './manifest.js';
import type { ResolvedConfiguration, SplitName, Task, TaskManifest, TaskRunRecord } from './types.js';

/**
 * Split/corpus gating for the public contract layer, proved through the **real executor** and the
 * actual model-facing messages it sends to an injected fake transport.
 *
 * Every fixture here is inert and synthetic: it is written into a temporary semester corpus, its hidden
 * file carries a sentinel string and no fixture from the real dev or test split is read or executed.
 * The claim under test is narrow and checkable: the `semester-contract@2` layer is delivered only on
 * the semester **dev** split, the baseline brief is delivered everywhere else, and the prompt hash is
 * decided by the same predicate. A test-labeled job must never receive a dev contract for a shared
 * family, and an undocumented boilerplate family on the test split must run normally instead of
 * throwing outside the run record.
 */

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A string that exists only in this test's synthetic hidden file, never in a prompt. */
const HIDDEN_SENTINEL = 'SENTINEL-HIDDEN-LITERAL-5c1f29';

/** The generated-boilerplate shape the layer exists to clarify; inert, not a real task's brief. */
function boilerplateBrief(id: string): string {
  return `# ${id}\n\nImplement it: paginate.\n\n${BOILERPLATE_MARKER}.\n`;
}

/** Write one inert task into a fresh semester corpus and load it through the real loader. */
function semesterTask(input: { id: string; group?: string }): Task {
  const root = mkdtempSync(join(tmpdir(), 'contract-scope-'));
  dirs.push(root);
  const dir = join(root, 'tasks', 'semester-feature', input.id);
  mkdirSync(join(dir, 'snapshot', 'src'), { recursive: true });
  writeFileSync(join(dir, 'snapshot', 'package.json'), '{ "name": "inert-fixture" }\n', 'utf8');
  writeFileSync(
    join(dir, 'snapshot', 'src', 'paginate.ts'),
    'export function paginate(): number {\n  return 1;\n}\n',
    'utf8',
  );
  mkdirSync(join(dir, 'acceptance'), { recursive: true });
  writeFileSync(
    join(dir, 'acceptance', 'main.acceptance.ts'),
    [
      "import { describe, expect, it } from 'vitest';",
      '',
      `describe('inert acceptance', () => {`,
      `  it('${HIDDEN_SENTINEL}', () => {`,
      '    expect(true).toBe(true);',
      '  });',
      '});',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(join(dir, 'spec.md'), boilerplateBrief(input.id), 'utf8');
  const manifest: Record<string, unknown> = {
    id: input.id,
    set: 'semester-feature',
    description: `inert synthetic fixture ${input.id}`,
    spec: 'spec.md',
    snapshot: 'snapshot',
    acceptance: ['acceptance/main.acceptance.ts'],
    expectedPolicyOutcome: 'allow',
    provenance: {
      source: 'an inert synthetic fixture written for the contract-scope test',
      license: 'none (not distributed)',
    },
    seed: false,
  };
  if (input.group !== undefined) {
    manifest.group = input.group;
  }
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const task = loadTasks(root, 'semester').find((entry) => entry.manifest.id === input.id);
  if (task === undefined) {
    throw new Error('the inert fixture corpus did not load');
  }
  return task;
}

function reply(content: string): HttpResponse {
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

/** A deterministic fake model that records every request body it was sent. */
function fakeModel(seen: string[]): Transport {
  return (_url, init) => {
    const body = init.body ?? '';
    seen.push(body);
    const content = body.includes('You are the reviewer')
      ? JSON.stringify({ accepted: true, findings: [] })
      : body.includes('You are the implementation agent')
        ? JSON.stringify({
            summary: 'inert change',
            files: [{ path: 'src/inert.ts', content: 'export const inert = 1;\n' }],
          })
        : '1. implement the inert fixture';
    return Promise.resolve(reply(content));
  };
}

class OkRunner implements SandboxRunner {
  run(_request: SandboxRunRequest): Promise<SandboxRunResult> {
    return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
  }
}

const ROUTER: RouterRules = {
  version: 'router@contract-scope-test',
  reviewedOnRisk: [],
  reviewedAmbiguity: 9,
  clarifyAmbiguity: 9,
  reviewedWithoutTests: false,
  escalateUntestedPass: false,
  checkedImpactFiles: 999,
  checkedLines: 999_999,
  checkedInterfaces: 999,
};

function dConfiguration(): ResolvedConfiguration {
  return resolveConfiguration({
    id: 'D',
    environment: 'sandbox',
    sets: ['semester-feature'],
  });
}

function settings(seen: string[]): LiveExecutorOptions {
  return {
    root: mkdtempSync(join(tmpdir(), 'contract-scope-runs-')),
    image: 'node:20',
    checks: [{ name: 'check-1', command: ['true'] }],
    maxRevisions: 2,
    coder: {
      provider: 'openai',
      model: 'inert-coder',
      family: 'inert-coder-family',
      apiKey: 'inert-coder-key',
      baseUrl: 'https://example.invalid/provider',
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
    },
    reviewer: {
      provider: 'openai',
      model: 'inert-reviewer',
      family: 'inert-reviewer-family',
      apiKey: 'inert-reviewer-key',
      baseUrl: 'https://example.invalid/provider',
      inputPerMillion: 0.15,
      outputPerMillion: 0.6,
    },
    budget: { maxTokens: 100_000, capUsd: 1 },
    acceptanceCommand: ['node', 'acceptance.mjs'],
    runner: new OkRunner(),
    transport: fakeModel(seen),
    router: ROUTER,
  };
}

async function execute(
  task: Task,
  split: SplitName,
  configuration: ResolvedConfiguration = dConfiguration(),
): Promise<{ record: TaskRunRecord; seen: string[] }> {
  const seen: string[] = [];
  const record = await createLiveExecutor(settings(seen)).executor({
    task,
    configuration,
    repeat: 0,
    seed: 'inert-seed',
    split,
  });
  return { record, seen };
}

function manifestOf(set: string): Pick<Task, 'manifest'> {
  return { manifest: { set } as unknown as TaskManifest };
}

describe('the contract layer’s scope is the semester dev split, and nothing else', () => {
  it('requires both the semester corpus and the dev split, for D and G but not the fixed path', () => {
    const dev = semesterTask({ id: 'scope-dev', group: 'feature-paginate' });
    const semester = { task: dev, split: 'dev' as const };
    const semesterTest = { task: dev, split: 'test' as const };
    const benchmark = { task: manifestOf('primary'), split: 'dev' as const };
    const heldout = { task: manifestOf('heldout-standard'), split: 'test' as const };

    expect(isContractScope(semester)).toBe(true);
    expect(isContractScope(semesterTest)).toBe(false);
    expect(isContractScope(benchmark)).toBe(false);
    expect(isContractScope(heldout)).toBe(false);

    expect(usesContractLayer(dConfiguration(), semester)).toBe(true);
    expect(usesContractLayer(dConfiguration(), semesterTest)).toBe(false);
    expect(usesContractLayer(dConfiguration(), benchmark)).toBe(false);
    expect(usesContractLayer(dConfiguration(), heldout)).toBe(false);
    // A fixed-path configuration never receives it, even on the semester dev split.
    expect(
      usesContractLayer(
        resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['semester-feature'] }),
        semester,
      ),
    ).toBe(false);
    // G is the adaptive path plus the audit, so it is in scope on dev and out of scope on test.
    const g = resolveConfiguration({ id: 'G', environment: 'sandbox', sets: ['semester-feature'] });
    expect(usesContractLayer(g, semester)).toBe(true);
    expect(usesContractLayer(g, semesterTest)).toBe(false);
  });
});

describe('a semester dev run receives the public contract', () => {
  it('sends the contract in the actual plan message, with no hidden sentinel, and hashes it', async () => {
    const devTask = semesterTask({ id: 'dev-delivered', group: 'feature-paginate' });
    const testTask = semesterTask({ id: 'test-baseline', group: 'feature-paginate' });

    const dev = await execute(devTask, 'dev');
    const test = await execute(testTask, 'test');

    const devPrompt = dev.seen[0] ?? '';
    const testPrompt = test.seen[0] ?? '';
    expect(devPrompt).toContain(CONTRACT_HEADING);
    expect(devPrompt).toContain(CONTRACT_VERSION);
    expect(devPrompt).not.toContain(HIDDEN_SENTINEL);
    // The task's own brief is still the brief; the layer is additive.
    expect(devPrompt).toContain(BOILERPLATE_MARKER);

    // A test-labeled task of the very same family keeps the baseline specification.
    expect(testPrompt).not.toContain(CONTRACT_HEADING);
    expect(testPrompt).not.toContain(CONTRACT_VERSION);
    expect(testPrompt).toContain(BOILERPLATE_MARKER);
    expect(testPrompt).not.toContain(HIDDEN_SENTINEL);

    // The hash names the layer exactly where the prompt carries it.
    expect(dev.record.promptHash).not.toBe(test.record.promptHash);
  });

  it('hashes a test-labeled semester task exactly like a non-semester dev task', async () => {
    // Same configuration, same prompt set; the only difference is the corpus/split predicate. If the
    // hash were keyed on the split string alone, these two would differ.
    const semesterTest = semesterTask({ id: 'hash-test', group: 'feature-paginate' });
    const benchmarkClone: Task = {
      ...semesterTest,
      manifest: { ...semesterTest.manifest, set: 'primary' },
    };
    const test = await execute(semesterTest, 'test');
    const benchmark = await execute(benchmarkClone, 'dev');
    expect(test.record.promptHash).toBe(benchmark.record.promptHash);
    expect(benchmark.seen[0] ?? '').not.toContain(CONTRACT_HEADING);
  });
});

describe('a boilerplate family the layer does not document fails closed on dev, not on test', () => {
  it('records a dev refusal before any model call instead of throwing out of the executor', async () => {
    const task = semesterTask({ id: 'undocumented-dev', group: 'sentinel-family-not-documented' });
    const dev = await execute(task, 'dev');
    expect(dev.record.outcome).toBe('failed');
    expect(dev.record.nullReason ?? '').toContain('has no public contract');
    expect(dev.seen).toHaveLength(0);
  });

  it('runs the same undocumented family on a test label with the untouched baseline brief', async () => {
    const task = semesterTask({ id: 'undocumented-test', group: 'sentinel-family-not-documented' });
    const test = await execute(task, 'test');
    expect(test.record.outcome).toBe('succeeded');
    const prompt = test.seen[0] ?? '';
    expect(prompt).toContain(BOILERPLATE_MARKER);
    expect(prompt).not.toContain(CONTRACT_HEADING);
    expect(prompt).not.toContain(HIDDEN_SENTINEL);
  });
});
