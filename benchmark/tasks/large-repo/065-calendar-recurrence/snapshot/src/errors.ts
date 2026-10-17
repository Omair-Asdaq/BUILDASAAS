/** Every way chronos refuses a request. The code is stable; the message is for people. */
export type CalendarErrorCode =
  | 'invalid_date'
  | 'invalid_time'
  | 'unknown_zone'
  | 'nonexistent_time'
  | 'ambiguous_time'
  | 'invalid_event'
  | 'invalid_rule'
  | 'not_found'
  | 'duplicate'
  | 'invalid_ical'
  | 'invalid_request';

export class CalendarError extends Error {
  readonly code: CalendarErrorCode;

  constructor(code: CalendarErrorCode, message: string) {
    super(message);
    this.name = 'CalendarError';
    this.code = code;
  }
}
