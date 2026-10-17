export type ImportErrorCode = 'empty_file' | 'missing_column' | 'duplicate_column';

/** A problem with the file as a whole: nothing is imported. A problem with one row is a `RowError` instead. */
export class ImportError extends Error {
  readonly code: ImportErrorCode;

  constructor(code: ImportErrorCode, message: string) {
    super(message);
    this.name = 'ImportError';
    this.code = code;
  }
}
