/** Every way the engine refuses a request. The code is stable; the message is for people. */
export type WorkflowErrorCode =
  | 'invalid_definition'
  | 'duplicate_definition'
  | 'unknown_definition'
  | 'unknown_handler'
  | 'duplicate_handler'
  | 'unknown_instance'
  | 'duplicate_instance'
  | 'not_cancellable'
  | 'not_waiting'
  | 'invalid_signal'
  | 'invalid_input'
  | 'step_timeout'
  | 'not_admitted'
  | 'invalid_record';

export class WorkflowError extends Error {
  readonly code: WorkflowErrorCode;

  constructor(code: WorkflowErrorCode, message: string) {
    super(message);
    this.name = 'WorkflowError';
    this.code = code;
  }
}

/**
 * What a handler throws to say how it failed. The code is matched against a retry policy's `nonRetryable`
 * list; any other thrown value is a retryable failure.
 */
export class HandlerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'HandlerError';
    this.code = code;
  }
}

/** A thrown value's message, whatever was thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A thrown value's code: a `HandlerError`'s or `WorkflowError`'s code, otherwise `null`. */
export function codeOf(error: unknown): string | null {
  return error instanceof HandlerError || error instanceof WorkflowError ? error.code : null;
}
