export type ConfigErrorCode =
  | 'parse_error'
  | 'invalid_schema'
  | 'invalid_config'
  | 'unknown_key'
  | 'invalid_reference'
  | 'unknown_reference'
  | 'reference_cycle';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class ConfigError extends Error {
  readonly code: ConfigErrorCode;
  /** Every problem found: one for most refusals, several for `invalid_config`. */
  readonly problems: readonly string[];

  constructor(code: ConfigErrorCode, message: string, problems: readonly string[] = [message]) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
    this.problems = problems;
  }
}
