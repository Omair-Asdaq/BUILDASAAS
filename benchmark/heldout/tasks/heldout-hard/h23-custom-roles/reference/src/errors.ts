/** Every refusal in the library: a stable `code` callers branch on, and a message for people. */
export type AccessErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'not_member'
  | 'forbidden'
  | 'escalation'
  | 'duplicate'
  | 'last_owner'
  | 'unknown_role'
  | 'cycle'
  | 'role_in_use';

export class AccessError extends Error {
  readonly code: AccessErrorCode;

  constructor(code: AccessErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'AccessError';
  }
}
