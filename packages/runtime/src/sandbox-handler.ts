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
  /**
   * **Required.** Binds this registration to the policy action it performs (`sandbox_exec`) on a
   * resource the operator names. With it, a stage the caller labels `read` — or `sandbox_exec` on a
   * different resource — is refused by the executor before a command starts.
   *
   * It has no default because the resource a sandbox stage is *about* cannot be inferred from its image
   * or its command: guessing one would be a policy decision made by the code instead of by the operator.
   * An earlier revision left the field optional, so a registration could be built with no binding at all;
   * that configuration is now refused at construction (see `sandboxHandler`).
   */
  authorization: { resource: string };
}

/**
 * Runs a stage's command in the sandbox and reports the result.
 *
 * The sandbox's own egress allowlist is a separate network control: it restricts where a command may
 * connect, and is not a policy decision. The policy decision for this handler is the binding below,
 * which is why `authorization` is required: a sandbox registration that cannot say what it is about
 * would be an effectful handler reachable on the caller's label.
 */
export function sandboxHandler(runner: SandboxRunner, config: SandboxStageConfig): StageHandler {
  // A JavaScript caller can still omit the field, so the requirement is enforced at runtime too rather
  // than only in the type: an unbound registration is not constructible, which is the whole point.
  const resource = config.authorization?.resource;
  if (typeof resource !== 'string' || resource.trim() === '') {
    throw new Error(
      "sandboxHandler requires authorization.resource: name the resource this stage's command is about " +
        "(for example 'sandbox:tests'), because a sandbox registration with no binding would run on " +
        "whatever action/resource the caller's stage label carries",
    );
  }
  return {
    requiredAuthorization: { action: 'sandbox_exec' as const, resource },
    async run(context) {
      const result = await runner.run({
        image: config.image,
        // The config arrays are copied, not passed by reference: the runner (or its request record)
        // must not be able to mutate the caller's configuration through the array it was handed.
        command: [...config.command],
        ...(config.workspace === undefined ? {} : { workspace: config.workspace }),
        ...(config.egressAllowlist === undefined ? {} : { egressAllowlist: [...config.egressAllowlist] }),
        ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
        // The attempt's abort, when the executor supplied one: a cancel reaches the running command
        // instead of waiting for its timeout. Absent, the runner's own timeout is the only bound.
        ...(context.signal === undefined ? {} : { signal: context.signal }),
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
