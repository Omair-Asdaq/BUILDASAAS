/** Every refusal in the wiki: a stable `code` callers branch on, its HTTP status, and a message for people. */
export type WikiErrorCode = 'invalid_input' | 'not_found' | 'conflict';

const STATUS: Readonly<Record<WikiErrorCode, number>> = { invalid_input: 400, not_found: 404, conflict: 409 };

export class WikiError extends Error {
  readonly code: WikiErrorCode;
  readonly status: number;

  constructor(code: WikiErrorCode, message: string) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.name = 'WikiError';
  }
}
