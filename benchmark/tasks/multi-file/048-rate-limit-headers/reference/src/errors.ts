export type GatewayErrorCode =
  | 'unknown_account'
  | 'duplicate_account'
  | 'invalid_tier'
  | 'invalid_limit'
  | 'duplicate_route'
  | 'invalid_route';

/** A configuration mistake. A bad request is never an exception: it is a response. */
export class GatewayError extends Error {
  readonly code: GatewayErrorCode;

  constructor(code: GatewayErrorCode, message: string) {
    super(message);
    this.name = 'GatewayError';
    this.code = code;
  }
}
