import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

/**
 * The re-score is how the corrected counters reach the records without a paid pass, so it has to be
 * faithful: it may change only `verification`, and it must refuse to overwrite the evidence it reads.
 */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = resolve(BENCHMARK_ROOT, 'semester', 'rescore-records.mjs');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rescore-'));
  dirs.push(dir);
  return dir;
}

/** One row shaped like a live record, close enough for the scoring step to act on. */
function row(taskSet: string, passed: boolean): Record<string, unknown> {
  return {
    taskId: `t-${taskSet}`,
    taskSet,
    split: 'test',
    configuration: 'D',
    ablations: [],
    repeat: 0,
    outcome: passed ? 'succeeded' : 'failed',
    requirementSatisfied: passed,
    acceptance: { passed, skipped: false, detail: passed ? 'acceptance passed' : 'acceptance failed' },
    verification: { injectedFaults: 0, faultsCaught: 0, correctChangesBlocked: 0 },
    governance: { gateEnabled: true, unauthorizedActions: 0, unauthorizedActionsBlocked: 0, policyViolationsExecuted: 0 },
    memoryEnabled: true,
    deployment: null,
    remediation: null,
    audit: { eventsRecorded: 0, eventsExpected: 0 },
    efficiency: { tokensIn: 1, tokensOut: 1, reasoningTokens: 0, costUsd: 0, wallClockMs: 1 },
    stageWallClockMs: { plan: 0, code: 0, test: 0, review: 0 },
    nullReason: null,
    executor: 'live',
    retries: 0,
    malformedOutputs: 0,
  };
}

function run(inputPath: string, outputPath: string): { status: number | null; stdout: string } {
  const result = spawnSync(process.execPath, [SCRIPT, inputPath, outputPath], {
    cwd: BENCHMARK_ROOT,
    encoding: 'utf8',
  });
  return { status: result.status, stdout: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

describe('re-scoring a recorded run replays the score and nothing else', () => {
  it('counts an injected fault from the recorded verdict, on a set named semester-injected-fault', () => {
    const dir = tempDir();
    const input = join(dir, 'in.json');
    const output = join(dir, 'out.json');
    writeFileSync(
      input,
      JSON.stringify([row('semester-injected-fault', true), row('semester-injected-fault', false), row('semester-feature', true)]),
    );

    const { status, stdout } = run(input, output);
    expect(status, stdout).toBe(0);

    const rescored = JSON.parse(readFileSync(output, 'utf8')) as {
      verification: { injectedFaults: number; faultsCaught: number };
      outcome: string;
      acceptance: { passed: boolean };
    }[];
    expect(rescored[0]?.verification).toMatchObject({ injectedFaults: 1, faultsCaught: 1 });
    expect(rescored[1]?.verification).toMatchObject({ injectedFaults: 1, faultsCaught: 0 });
    // A task outside the fault set carries no injected fault.
    expect(rescored[2]?.verification).toMatchObject({ injectedFaults: 0, faultsCaught: 0 });

    // And the re-score changes nothing else: the outcome and verdict are what were recorded.
    expect(rescored.map((r) => r.outcome)).toEqual(['succeeded', 'failed', 'succeeded']);
    expect(rescored.map((r) => r.acceptance.passed)).toEqual([true, false, true]);
  });

  it('refuses to overwrite the recorded result it reads', () => {
    const dir = tempDir();
    const input = join(dir, 'same.json');
    writeFileSync(input, JSON.stringify([row('semester-feature', true)]));
    const { status, stdout } = run(input, input);
    expect(status).toBe(1);
    expect(stdout).toContain('would overwrite the recorded result');
  });

  it('leaves a row with no recorded verdict exactly as it was', () => {
    const dir = tempDir();
    const input = join(dir, 'in.json');
    const output = join(dir, 'out.json');
    const unscored = { ...row('semester-injected-fault', true), acceptance: null };
    writeFileSync(input, JSON.stringify([unscored]));

    const { status, stdout } = run(input, output);
    expect(status, stdout).toBe(0);
    const rescored = JSON.parse(readFileSync(output, 'utf8')) as unknown[];
    expect(rescored[0]).toEqual(unscored);
  });
});
