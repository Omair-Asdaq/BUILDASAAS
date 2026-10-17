export type AccessErrorCode =
  | 'invalid_id'
  | 'invalid_name'
  | 'invalid_role'
  | 'invalid_action'
  | 'invalid_kind'
  | 'duplicate'
  | 'unknown_user'
  | 'unknown_team'
  | 'unknown_resource'
  | 'not_a_member'
  | 'resource_not_empty'
  | 'team_cycle'
  | 'team_has_subteams';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class AccessError extends Error {
  readonly code: AccessErrorCode;

  constructor(code: AccessErrorCode, message: string) {
    super(message);
    this.name = 'AccessError';
    this.code = code;
  }
}
