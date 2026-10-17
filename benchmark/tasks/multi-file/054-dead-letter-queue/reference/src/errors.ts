export type QueueErrorCode = 'invalid_job_type' | 'invalid_option' | 'unknown_job' | 'not_leased' | 'not_dead';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class QueueError extends Error {
  readonly code: QueueErrorCode;

  constructor(code: QueueErrorCode, message: string) {
    super(message);
    this.name = 'QueueError';
    this.code = code;
  }
}

/** Thrown by a handler to fail its job for good, without retrying. */
export class PermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentError';
  }
}
