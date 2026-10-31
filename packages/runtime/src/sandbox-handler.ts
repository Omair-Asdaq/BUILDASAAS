import type { SandboxRunner } from '@buildasaas/sandbox';

import { checkFailureReason } from './agent-path.js';
import { StageOutcome } from './stage-outcome.js';
import type { StageHandler } from './types.js';

export interface SandboxStageConfig {
  image: string;
  command: string[];
  workspace?: string;
  egressAllowlist?: string[];
  timeoutMs?: number;
}

/** Runs a stage's command in the sandbox and reports the result. */
export function sandboxHandler(runner: SandboxRunner, config: SandboxStageConfig): StageHandler {
  return {
    async run(context) {
      const result = await runner.run({
        image: config.image,
        // The config arrays are copied, not passed by reference: the runner (or its request record)
        // must not be able to mutate the caller's configuration through the array it was handed.
        command: [...config.command],
        ...(config.workspace === undefined ? {} : { workspace: config.workspace }),
        ...(config.egressAllowlist === undefined ? {} : { egressAllowlist: [...config.egressAllowlist] }),
        ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      });
      context.span.setAttribute('sandbox.exitCode', result.exitCode);
      if (result.timedOut) {
        // A timeout is not a successful command, even if the runner reports a zero exit code.
        // The command may have changed its workspace before it was stopped, so retain the claim.
        throw new StageOutcome('unresolved', `sandbox timed out: ${checkFailureReason(result)}`);
      }
      if (result.exitCode !== 0) {
        // `tsc` writes its diagnostics to stdout, so a detail built from stderr alone records the exit
        // code and discards the cause — the same defect the during-run check had (see
        // `checkFailureReason`).
        // The exit code is a definite command failure; effects before that failure may still exist.
        throw new StageOutcome('failed', `sandbox exited ${result.exitCode}: ${checkFailureReason(result)}`);
      }
      return { detail: result.stdout.trim() || 'ok' };
    },
  };
}
