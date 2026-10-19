/** Every refusal in the kitchen: a stable `code` callers branch on, and a message for people. */
export type KitchenErrorCode = 'invalid_input' | 'not_found' | 'duplicate';

export class KitchenError extends Error {
  readonly code: KitchenErrorCode;

  constructor(code: KitchenErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'KitchenError';
  }
}
