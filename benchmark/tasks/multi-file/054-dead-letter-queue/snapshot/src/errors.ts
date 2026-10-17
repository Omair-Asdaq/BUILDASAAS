export type QueueErrorCode = 'invalid_job_type' | 'invalid_option' | 'unknown_job' | 'not_leased';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class QueueError extends Error {
  readonly code: QueueErrorCode;

  constructor(code: QueueErrorCode, message: string) {
    super(message);
    this.name = 'QueueError';
    this.code = code;
  }
}
