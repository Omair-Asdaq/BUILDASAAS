import type { Clock } from '../clock.js';
import type { RetryPolicy } from '../definition/types.js';
import { WorkflowError, codeOf, messageOf } from '../errors.js';
import { clone, isJson } from '../json.js';
import type { JsonValue } from '../json.js';
import type { Handler, StepContext } from '../registry/handlers.js';
import { canRetry, delayBefore } from './retry.js';

export type AttemptOutcome =
  | { readonly kind: 'completed'; readonly output: JsonValue }
  | { readonly kind: 'retry'; readonly delayMs: number; readonly error: string }
  | { readonly kind: 'failed'; readonly error: string; readonly code: string | null };

/**
 * One attempt of a handler. Its output must be JSON. A handler that runs longer than `timeoutMs` on the clock
 * has failed with `step_timeout`, whatever it returned. A failure is retried while the policy allows.
 */
export async function runAttempt(
  handler: Handler,
  input: JsonValue,
  context: StepContext,
  policy: RetryPolicy,
  clock: Clock,
  timeoutMs?: number,
): Promise<AttemptOutcome> {
  const started = clock.now();
  let failure: unknown;
  try {
    const output = await handler(clone(input), context);
    if (!isJson(output)) {
      throw new WorkflowError('invalid_input', `handler of ${context.step} returned a value that is not JSON`);
    }
    if (timeoutMs !== undefined && clock.now() - started > timeoutMs) {
      throw new WorkflowError('step_timeout', `${context.step} took ${clock.now() - started} ms, more than ${timeoutMs} ms`);
    }
    return { kind: 'completed', output: clone(output) };
  } catch (error) {
    failure = error;
  }
  if (canRetry(policy, context.attempt, failure)) {
    return { kind: 'retry', delayMs: delayBefore(policy, context.attempt + 1), error: messageOf(failure) };
  }
  return { kind: 'failed', error: messageOf(failure), code: codeOf(failure) };
}
