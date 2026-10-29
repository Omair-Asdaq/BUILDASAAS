/** Every way the service refuses a request. The code is stable; the message is for people. */
export type AuthzErrorCode =
  | 'not_found'
  | 'duplicate'
  | 'invalid_id'
  | 'invalid_permission'
  | 'invalid_role'
  | 'invalid_binding'
  | 'invalid_attributes'
  | 'invalid_request'
  | 'invalid_document'
  | 'invalid_condition'
  | 'cycle'
  | 'in_use'
  | 'forbidden';

export class AuthzError extends Error {
  readonly code: AuthzErrorCode;

  constructor(code: AuthzErrorCode, message: string) {
    super(message);
    this.name = 'AuthzError';
    this.code = code;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
