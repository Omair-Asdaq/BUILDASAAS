import type { InputMapping } from '../io/input-mapping.js';

export type Backoff = 'fixed' | 'exponential';

/** How a failing step is retried. */
export interface RetryPolicy {
  /** Attempts in all, the first included: 1 means no retry. */
  readonly maxAttempts: number;
  /** The wait before the second attempt. */
  readonly initialDelayMs: number;
  readonly backoff: Backoff;
  /** The longest wait between attempts, for exponential backoff. */
  readonly maxDelayMs?: number;
  /** `HandlerError` codes that fail the step at once. */
  readonly nonRetryable?: readonly string[];
}

export const NO_RETRY: RetryPolicy = { maxAttempts: 1, initialDelayMs: 0, backoff: 'fixed' };

export interface TaskStep {
  readonly kind: 'task';
  readonly name: string;
  /** The registered handler that does the step's work. */
  readonly handler: string;
  readonly input?: InputMapping;
  readonly retry?: RetryPolicy;
  /** A handler that runs longer than this on the engine's clock has failed, as `step_timeout`. */
  readonly timeoutMs?: number;
  /** A handler that undoes the step, run when a later step fails for good or the instance is cancelled. */
  readonly compensate?: string;
  /** How the compensation is retried; the policy the step itself runs under when not given. */
  readonly compensationRetry?: RetryPolicy;
}

export interface WaitStep {
  readonly kind: 'wait';
  readonly name: string;
  /** The signal that completes the step; its payload is the step's output. */
  readonly signal: string;
}

export type StepDefinition = TaskStep | WaitStep;

export interface WorkflowDefinition {
  readonly name: string;
  readonly version: number;
  readonly steps: readonly StepDefinition[];
  /** The retry policy of every task step that does not set its own. */
  readonly defaultRetry?: RetryPolicy;
}

/** A definition's name and version: what an instance records of it. */
export interface DefinitionRef {
  readonly name: string;
  readonly version: number;
}

export function retryOf(definition: WorkflowDefinition, step: TaskStep): RetryPolicy {
  return step.retry ?? definition.defaultRetry ?? NO_RETRY;
}

export function compensationRetryOf(definition: WorkflowDefinition, step: TaskStep): RetryPolicy {
  return step.compensationRetry ?? retryOf(definition, step);
}
