/** Every refusal in the service: a stable `code` callers branch on, and a message for people. */
export type StoreErrorCode =
  | 'invalid_input'
  | 'invalid_event'
  | 'invalid_state'
  | 'concurrency'
  | 'not_found'
  | 'duplicate';

export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'StoreError';
  }
}
