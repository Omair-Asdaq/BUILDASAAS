import type { SandboxRunner } from '@buildasaas/sandbox';

import { checkFailureReason } from './agent-path.js';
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
      if (result.exitCode !== 0) {
        // `tsc` writes its diagnostics to stdout, so a detail built from stderr alone records the exit
        // code and discards the cause — the same defect the during-run check had (see
        // `checkFailureReason`).
        throw new Error(
          `sandbox exited ${result.exitCode}: ${checkFailureReason(result)}`,
        );
      }
      return { detail: result.stdout.trim() || 'ok' };
    },
  };
}
