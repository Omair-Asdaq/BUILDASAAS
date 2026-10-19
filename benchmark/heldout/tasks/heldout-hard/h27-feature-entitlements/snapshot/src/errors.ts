/** Every refusal in the service: a stable `code` callers branch on, and a message for people. */
export type AppErrorCode = 'invalid_input' | 'not_found' | 'forbidden' | 'limit_reached' | 'duplicate';

export class AppError extends Error {
  readonly code: AppErrorCode;

  constructor(code: AppErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'AppError';
  }
}
