export type AuditErrorCode = 'invalid_event' | 'invalid_query' | 'invalid_policy' | 'unknown_record';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class AuditError extends Error {
  readonly code: AuditErrorCode;

  constructor(code: AuditErrorCode, message: string) {
    super(message);
    this.name = 'AuditError';
    this.code = code;
  }
}
