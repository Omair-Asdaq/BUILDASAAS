export type I18nErrorCode =
  | 'invalid_locale'
  | 'invalid_fallback'
  | 'invalid_key'
  | 'invalid_message'
  | 'missing_param'
  | 'invalid_param';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class I18nError extends Error {
  readonly code: I18nErrorCode;

  constructor(code: I18nErrorCode, message: string) {
    super(message);
    this.name = 'I18nError';
    this.code = code;
  }
}
