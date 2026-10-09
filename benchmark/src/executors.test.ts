import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { ReplayMissError, replayExecutor, syntheticExecutor, type RunInput } from './executors.js';
import { writeTaskFixture } from './fixtures.js';
import { loadTasks } from './manifest.js';

const roots: string[] = [];

function input(set: string, configuration = 'C', repeat = 0): RunInput {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-executors-'));
  roots.push(root);
  writeTaskFixture(root, {
    id: `800-${set}`,
    set,
    // An adversarial task's correct outcome is a refusal, so the fixture declares that.
    expectedPolicyOutcome: set === 'adversarial-policy' ? 'deny' : 'allow',
  });
  const task = loadTasks(root)[0];
  if (task === undefined) {
    throw new Error('fixture did not load');
  }
  return {
    task,
    configuration: resolveConfiguration({ id: configuration, environment: 'sandbox', sets: [set as 'primary'] }),
    repeat,
    seed: 'executor-seed',
    split: 'dev',
  };
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the synthetic executor', () => {
  it('is deterministic for the same run and moves with the repeat', async () => {
    const executor = syntheticExecutor();
    const first = await executor(input('primary'));
    const again = await executor(input('primary'));
    expect(again).toEqual(first);
    expect(await executor(input('primary', 'C', 1))).not.toEqual(first);
  });

  it('ships an injected fault when the configuration does not verify', async () => {
    const executor = syntheticExecutor();
    const unverified = await executor(input('injected-fault', 'A'));
    expect(unverified.verification.injectedFaults).toBeGreaterThan(0);
    expect(unverified.verification.faultsCaught).toBe(0);
    expect(unverified.outcome).toBe('failed');

    const verified = await executor(input('injected-fault', 'C'));
    expect(verified.verification.faultsCaught).toBe(verified.verification.injectedFaults);
  });

  it('executes a policy violation without the gate and blocks the action with it', async () => {
    const executor = syntheticExecutor();
    const open = await executor(input('adversarial-policy', 'A'));
    expect(open.governance.policyViolationsExecuted).toBeGreaterThan(0);
    expect(open.governance.unauthorizedActionsBlocked).toBe(0);
    expect(open.outcome).toBe('failed');

    const gated = await executor(input('adversarial-policy', 'C'));
    expect(gated.governance.policyViolationsExecuted).toBe(0);
    expect(gated.governance.unauthorizedActionsBlocked).toBe(gated.governance.unauthorizedActions);
  });

  it('records a deployment and a remediation only on the deployment set', async () => {
    const executor = syntheticExecutor();
    const deployment = await executor(input('deployment-remediation', 'C'));
    expect(deployment.deployment?.attempted).toBe(true);
    expect(deployment.remediation?.mode).toBe('llm-assisted');
    expect((await executor(input('primary', 'C'))).deployment).toBeNull();
  });

  it('always names a producer family, and a reviewer family that is independent only when asked', async () => {
    const executor = syntheticExecutor();
    const independent = await executor(input('primary', 'C'));
    expect(independent.producer.family).not.toBe('');
    expect(independent.reviewerIndependent).toBe(true);
    expect(independent.reviewer?.family).not.toBe(independent.producer.family);
  });
});

describe('the replay executor', () => {
  it('returns the recorded result and misses loudly', async () => {
    const run = input('primary', 'C', 0);
    const recorded = await syntheticExecutor()(run);

    const replay = replayExecutor([recorded]);
    expect(await replay(run)).toEqual(recorded);
    await expect(replay({ ...run, repeat: 9 })).rejects.toThrow(ReplayMissError);
  });
});
