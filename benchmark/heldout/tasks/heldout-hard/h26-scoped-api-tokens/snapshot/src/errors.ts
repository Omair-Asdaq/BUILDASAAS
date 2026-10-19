/** Every refusal in the API: a stable `code` callers branch on, its HTTP status, and a message for people. */
export type ApiErrorCode = 'invalid_input' | 'unauthenticated' | 'forbidden' | 'not_found' | 'duplicate';

const STATUS: Readonly<Record<ApiErrorCode, number>> = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  duplicate: 409,
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;

  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.name = 'ApiError';
  }
}
