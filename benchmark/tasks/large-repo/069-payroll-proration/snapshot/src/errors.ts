export type PayErrorCode =
  | 'invalid_input'
  | 'invalid_date'
  | 'invalid_amount'
  | 'unknown_employee'
  | 'unknown_period'
  | 'unknown_run'
  | 'duplicate'
  | 'invalid_state'
  | 'no_contract';

export class PayError extends Error {
  readonly code: PayErrorCode;

  constructor(code: PayErrorCode, message: string) {
    super(message);
    this.name = 'PayError';
    this.code = code;
  }
}
