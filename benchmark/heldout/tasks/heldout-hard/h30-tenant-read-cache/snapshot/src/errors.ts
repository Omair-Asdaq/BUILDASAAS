/** Every refusal in the API: a stable `code` callers branch on, its HTTP status, and a message for people. */
export type AppErrorCode = 'invalid_input' | 'unauthenticated' | 'forbidden' | 'not_found';

const STATUS: Readonly<Record<AppErrorCode, number>> = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
};

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;

  constructor(code: AppErrorCode, message: string) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.name = 'AppError';
  }
}
