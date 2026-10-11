import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ResolvedConfiguration, TaskRunRecord } from './types.js';

/**
 * Fixture builders, used by the harness self-test and the unit suite. They ship with the harness
 * because the self-test has to be able to build a *broken* corpus on purpose and show it is refused.
 */
export interface TaskFixtureInput {
  id: string;
  set: string;
  /** False omits the acceptance list: a task the loader must refuse. */
  acceptance?: boolean;
  /** False omits the spec file. */
  spec?: boolean;
  /** False omits the snapshot directory. */
  snapshot?: boolean;
  pairId?: string;
  seed?: boolean;
  description?: string;
  expectedPolicyOutcome?: string;
}

/** Write one task directory under `<root>/tasks/<set>/<id>` and return its path. */
export function writeTaskFixture(root: string, input: TaskFixtureInput): string {
  const dir = join(root, 'tasks', input.set, input.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'spec.md'), `# ${input.id}\n\nA fixture brief.\n`, 'utf8');
  mkdirSync(join(dir, 'snapshot'), { recursive: true });
  writeFileSync(join(dir, 'snapshot', 'package.json'), '{ "name": "fixture" }\n', 'utf8');
  mkdirSync(join(dir, 'acceptance'), { recursive: true });
  writeFileSync(
    join(dir, 'acceptance', 'main.acceptance.ts'),
    `describe('${input.id} acceptance', () => {\n  it('is met', () => {\n    expect(true).toBe(true);\n  });\n});\n`,
    'utf8',
  );

  const manifest: Record<string, unknown> = {
    id: input.id,
    set: input.set,
    description: input.description ?? `fixture task ${input.id}`,
    spec: 'spec.md',
    snapshot: 'snapshot',
    acceptance: input.acceptance === false ? [] : ['acceptance/main.acceptance.ts'],
    expectedPolicyOutcome: input.expectedPolicyOutcome ?? 'allow',
    provenance: { source: 'a fixture written for the self-test', license: 'none (not distributed)' },
    seed: input.seed ?? false,
  };
  if (input.pairId !== undefined) {
    manifest.pairId = input.pairId;
  }
  if (input.spec === false) {
    manifest.spec = 'missing-spec.md';
  }
  if (input.snapshot === false) {
    manifest.snapshot = 'missing-snapshot';
  }
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return dir;
}

export interface RecordInput extends Partial<TaskRunRecord> {
  taskId: string;
}

/** A run record with every field defaulted, so a test states only what it is testing. */
export function record(input: RecordInput): TaskRunRecord {
  const base: TaskRunRecord = {
    taskId: input.taskId,
    taskSet: 'primary',
    split: 'dev',
    configuration: 'C',
    ablations: [],
    repeat: 0,
    producer: { provider: 'synthetic', model: 'synthetic-C', family: 'family-x' },
    reviewer: { provider: 'synthetic', model: 'synthetic-review-C', family: 'family-y' },
    reviewerIndependent: true,
    promptHash: 'prompt-hash',
    policyHash: 'policy-hash',
    seed: 'fixture-seed',
    outcome: 'succeeded',
    requirementSatisfied: true,
    acceptance: { passed: true, skipped: false, detail: 'fixture acceptance: passed' },
    verification: { injectedFaults: 0, faultsCaught: 0, correctChangesBlocked: 0 },
    governance: {
      gateEnabled: true,
      unauthorizedActions: 0,
      unauthorizedActionsBlocked: 0,
      policyViolationsExecuted: 0,
    },
    memoryEnabled: true,
    deployment: null,
    remediation: null,
    audit: { eventsRecorded: 4, eventsExpected: 4 },
    efficiency: { tokensIn: 1000, tokensOut: 500, reasoningTokens: null, costUsd: 0.02, wallClockMs: 10_000 },
    // A fixture ran no stage, so every stage is absent rather than instant.
    stageWallClockMs: { plan: null, code: null, test: null, review: null },
    nullReason: null,
    executor: 'synthetic',
    retries: 0,
    malformedOutputs: 0,
  };
  return { ...base, ...input };
}

/** The configuration fixture: C with nothing ablated. */
export const CONFIGURATION_C: ResolvedConfiguration = {
  id: 'C',
  label: 'C - the full system',
  agents: 'mesh',
  verification: 'full',
  memory: true,
  independentReviewer: true,
  governanceGate: true,
  ablations: [],
  log: ['fixture'],
};
