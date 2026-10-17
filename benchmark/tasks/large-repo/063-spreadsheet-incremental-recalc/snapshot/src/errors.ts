/** Every way the engine refuses a request. The code is stable; the message is for people. */
export type SheetErrorCode =
  | 'invalid_address'
  | 'invalid_range'
  | 'parse_error'
  | 'unknown_sheet'
  | 'duplicate_sheet'
  | 'invalid_name'
  | 'unknown_name'
  | 'unknown_function'
  | 'invalid_input'
  | 'invalid_operation'
  | 'nothing_to_undo'
  | 'nothing_to_redo'
  | 'invalid_csv'
  | 'invalid_document';

export class SheetError extends Error {
  readonly code: SheetErrorCode;

  constructor(code: SheetErrorCode, message: string) {
    super(message);
    this.name = 'SheetError';
    this.code = code;
  }
}
