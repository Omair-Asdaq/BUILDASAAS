export type BookingErrorCode =
  | 'invalid_time'
  | 'invalid_rule'
  | 'unknown_resource'
  | 'unknown_booking'
  | 'in_the_past'
  | 'outside_hours'
  | 'conflict'
  | 'already_cancelled'
  | 'not_recurring'
  | 'not_an_occurrence';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class BookingError extends Error {
  readonly code: BookingErrorCode;

  constructor(code: BookingErrorCode, message: string) {
    super(message);
    this.name = 'BookingError';
    this.code = code;
  }
}
