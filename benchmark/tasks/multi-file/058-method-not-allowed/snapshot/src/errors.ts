export type RouterErrorCode = 'invalid_route' | 'duplicate_route' | 'unknown_route' | 'invalid_params';

/** A mistake in setting routes up; callers branch on the code, never on the message. */
export class RouterError extends Error {
  readonly code: RouterErrorCode;

  constructor(code: RouterErrorCode, message: string) {
    super(message);
    this.name = 'RouterError';
    this.code = code;
  }
}

/**
 * Thrown to answer with a status: `throw new HttpError(404, 'no such user')`. The message is shown to the client
 * only for a status below 500.
 */
export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }

  get expose(): boolean {
    return this.status < 500;
  }
}
