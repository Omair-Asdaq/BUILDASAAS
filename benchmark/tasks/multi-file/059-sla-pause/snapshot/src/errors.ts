export type SlaErrorCode =
  | 'invalid_calendar'
  | 'invalid_policy'
  | 'invalid_ticket'
  | 'unknown_ticket'
  | 'invalid_transition';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class SlaError extends Error {
  readonly code: SlaErrorCode;

  constructor(code: SlaErrorCode, message: string) {
    super(message);
    this.name = 'SlaError';
    this.code = code;
  }
}
