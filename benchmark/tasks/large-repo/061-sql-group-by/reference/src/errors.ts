/** Every way the engine refuses a statement. The code is stable; the message is for people. */
export type SqlErrorCode =
  | 'syntax_error'
  | 'unsupported'
  | 'unknown_table'
  | 'duplicate_table'
  | 'unknown_column'
  | 'ambiguous_column'
  | 'duplicate_column'
  | 'unknown_function'
  | 'wrong_arguments'
  | 'type_error'
  | 'division_by_zero'
  | 'not_null_violation'
  | 'primary_key_violation'
  | 'wrong_parameter_count'
  | 'invalid_limit'
  | 'not_grouped'
  | 'misuse_of_aggregate';

export class SqlError extends Error {
  readonly code: SqlErrorCode;
  /** Where in the statement text the problem is, when known. */
  readonly position: number | null;

  constructor(code: SqlErrorCode, message: string, position: number | null = null) {
    super(position === null ? message : `${message} (at ${position})`);
    this.name = 'SqlError';
    this.code = code;
    this.position = position;
  }
}
