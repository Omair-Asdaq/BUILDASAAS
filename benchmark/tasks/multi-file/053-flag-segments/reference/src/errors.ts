export type FlagErrorCode =
  | 'invalid_key'
  | 'duplicate_flag'
  | 'unknown_flag'
  | 'unknown_environment'
  | 'invalid_variations'
  | 'invalid_rule'
  | 'invalid_rollout'
  | 'invalid_config'
  | 'duplicate_segment'
  | 'unknown_segment'
  | 'segment_in_use';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class FlagError extends Error {
  readonly code: FlagErrorCode;

  constructor(code: FlagErrorCode, message: string) {
    super(message);
    this.name = 'FlagError';
    this.code = code;
  }
}
