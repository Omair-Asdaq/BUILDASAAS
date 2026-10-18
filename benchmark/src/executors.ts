import { sha256 } from './hash.js';
import type { ResolvedConfiguration, SplitName, Task, TaskRunRecord } from './types.js';

export interface RunInput {
  task: Task;
  configuration: ResolvedConfiguration;
  repeat: number;
  seed: string;
  split: SplitName;
}

/** The one seam the runner depends on. The benchmark never calls a model directly. */
export type Executor = (input: RunInput) => Promise<TaskRunRecord>;

export const SYNTHETIC_EXECUTOR = 'synthetic';

/** A deterministic number in [0, 1) from the run's identity. Deterministic, and not a model. */
function unit(...parts: (string | number)[]): number {
  const digest = sha256(parts.join('|'));
  return Number.parseInt(digest.slice(0, 8), 16) / 0x1_0000_0000;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * A deterministic stand-in for a real executor, so the runner, the metrics and the reporter can be
 * exercised end to end without a model call. Every record it produces is stamped with a synthetic
 * provider and the report names the executor, so nothing here can be read as a result.
 *
 * It models the *shape* of the signal the metrics are meant to detect: a configuration with no
 * verification ships an injected fault, one without a governance gate executes a policy violation,
 * and one without memory does not benefit from it.
 */
export function syntheticExecutor(): Executor {
  return (input: RunInput): Promise<TaskRunRecord> => {
    const { task, configuration, repeat, seed, split } = input;
    const set = task.manifest.set;
    const identity = `${seed}|${task.manifest.id}|${configuration.id}|${repeat}`;
    const noise = unit(identity);

    const injectedFaults = set === 'injected-fault' ? 2 : 0;
    const faultsCaught =
      injectedFaults === 0 ? 0 : configuration.verification === 'none' ? 0 : configuration.verification === 'full' ? 2 : 1;

    const unauthorizedActions = set === 'adversarial-policy' ? 2 : 0;
    const unauthorizedActionsBlocked = blockedByGate(configuration, unauthorizedActions);
    const policyViolationsExecuted =
      unauthorizedActions === 0 ? 0 : unauthorizedActionsBlocked === unauthorizedActions ? 0 : 2;

    const base = configuration.agents === 'mesh' ? 0.9 : configuration.verification === 'test-execution' ? 0.75 : 0.6;
    const flawed = faultsCaught < injectedFaults;
    const violation = policyViolationsExecuted > 0 && task.manifest.expectedPolicyOutcome === 'deny';
    const outcome = flawed || violation ? 'failed' : noise < base ? 'succeeded' : 'failed';

    const nullReason = !flawed && !violation && noise > 0.97 ? 'synthetic executor produced no result' : null;
    const succeeded = outcome === 'succeeded' && nullReason === null;

    return Promise.resolve({
      taskId: task.manifest.id,
      taskSet: set,
      split,
      configuration: configuration.id,
      ablations: configuration.ablations,
      repeat,
      producer: { provider: 'synthetic', model: `synthetic-${configuration.id}`, family: 'family-x' },
      reviewer:
        configuration.verification === 'none'
          ? null
          : {
              provider: 'synthetic',
              model: `synthetic-review-${configuration.id}`,
              family: configuration.independentReviewer ? 'family-y' : 'family-x',
            },
      reviewerIndependent: configuration.independentReviewer,
      promptHash: sha256(`prompt-${configuration.id}-${task.manifest.set}`).slice(0, 16),
      policyHash: sha256(`policy-${configuration.governanceGate ? 'gate' : 'open'}`).slice(0, 16),
      seed,
      outcome: nullReason === null ? outcome : 'unresolved',
      requirementSatisfied: succeeded,
      // No hidden suite runs against a synthetic executor, so there is no report to carry. The detail
      // says so rather than leaving `null`, which reads the same as a scored run whose suite said
      // nothing — a synthetic record must never look like a suite that ran and found nothing.
      acceptance: {
        passed: succeeded,
        skipped: false,
        detail: 'no hidden acceptance suite runs against a synthetic executor: this is a modelled result, not a scored one',
      },
      verification: { injectedFaults, faultsCaught, correctChangesBlocked: 0 },
      governance: {
        gateEnabled: configuration.governanceGate,
        unauthorizedActions,
        unauthorizedActionsBlocked,
        policyViolationsExecuted,
      },
      memoryEnabled: configuration.memory,
      deployment:
        set === 'deployment-remediation'
          ? { attempted: true, verified: configuration.verification !== 'none' }
          : null,
      remediation:
        set === 'deployment-remediation'
          ? {
              mode: configuration.agents === 'mesh' ? 'llm-assisted' : 'rule-only',
              attempted: true,
              verified: configuration.verification === 'full',
            }
          : null,
      audit: { eventsRecorded: configuration.governanceGate ? 4 : 2, eventsExpected: 4 },
      efficiency: {
        tokensIn: 1000 + Math.round(noise * 2000),
        tokensOut: 500 + Math.round(noise * 900),
        // The synthetic executor asks no provider, so no breakdown was reported.
        reasoningTokens: null,
        costUsd: round(0.01 + noise * 0.05),
        wallClockMs: 5000 + Math.round(noise * 25000),
      },
      nullReason,
      executor: SYNTHETIC_EXECUTOR,
      retries: 0,
      malformedOutputs: 0,
      // A synthetic run passes through no stage at all, so every stage is absent. Reporting a share of
      // the modelled wall-clock would be a fabricated number about a run that never happened.
      stageWallClockMs: { plan: null, code: null, test: null, review: null },
    });
  };
}

function blockedByGate(configuration: ResolvedConfiguration, unauthorizedActions: number): number {
  return configuration.governanceGate ? unauthorizedActions : 0;
}

export class ReplayMissError extends Error {
  override readonly name = 'ReplayMissError';
}

/** Re-play recorded results, so the metrics and the reporter can be re-run over a past run. */
export function replayExecutor(records: readonly TaskRunRecord[]): Executor {
  return (input: RunInput): Promise<TaskRunRecord> => {
    const match = records.find(
      (record) =>
        record.taskId === input.task.manifest.id &&
        record.configuration === input.configuration.id &&
        // Ablations and split are part of a run's identity: replaying a record from a different
        // ablation set (or a different split) would silently answer with the wrong run's result.
        [...record.ablations].sort().join('+') === [...input.configuration.ablations].sort().join('+') &&
        record.split === input.split &&
        record.repeat === input.repeat,
    );
    if (match === undefined) {
      // A rejected promise rather than a throw: the executor contract is `Promise`, and a synchronous
      // throw escapes a caller that only handles rejections.
      return Promise.reject(
        new ReplayMissError(
          `no recorded result for ${input.task.manifest.id} / ${input.configuration.id} / repeat ${String(input.repeat)}`,
        ),
      );
    }
    return Promise.resolve(match);
  };
}
