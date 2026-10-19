/** Every refusal in the service: a stable `code` callers branch on, and a message for people. */
export type ServiceErrorCode = 'invalid_input' | 'not_found' | 'duplicate' | 'unverified' | 'forbidden';

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;

  constructor(code: ServiceErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'ServiceError';
  }
}
