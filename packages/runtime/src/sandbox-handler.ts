import type { SandboxRunner } from '@buildasaas/sandbox';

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
        command: config.command,
        ...(config.workspace === undefined ? {} : { workspace: config.workspace }),
        ...(config.egressAllowlist === undefined ? {} : { egressAllowlist: config.egressAllowlist }),
        ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      });
      context.span.setAttribute('sandbox.exitCode', result.exitCode);
      if (result.exitCode !== 0) {
        throw new Error(`sandbox exited ${result.exitCode}: ${result.stderr.trim()}`);
      }
      return { detail: result.stdout.trim() || 'ok' };
    },
  };
}
