import type { Page } from './pages.js';

/** Every refusal in the wiki: a stable `code` callers branch on, its HTTP status, and a message for people. */
export type WikiErrorCode = 'invalid_input' | 'not_found' | 'conflict' | 'version_conflict';

const STATUS: Readonly<Record<WikiErrorCode, number>> = {
  invalid_input: 400,
  not_found: 404,
  conflict: 409,
  version_conflict: 412,
};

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

/** A write made from an out-of-date copy of a page, refused (README, rule 1); it carries the page as it is now. */
export class VersionConflict extends WikiError {
  constructor(readonly current: Page) {
    super('version_conflict', `${current.id} is at version ${String(current.version)}: the write was made from an older copy`);
  }
}
