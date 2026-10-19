/** Every refusal in search: a stable `code` callers branch on, and a message for people. */
export type SearchErrorCode = 'invalid_input' | 'not_found';

export class SearchError extends Error {
  readonly code: SearchErrorCode;

  constructor(code: SearchErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'SearchError';
  }
}
