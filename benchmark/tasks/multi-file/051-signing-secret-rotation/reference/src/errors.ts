export type WebhookErrorCode =
  | 'invalid_url'
  | 'invalid_event_type'
  | 'unknown_endpoint'
  | 'invalid_overlap'
  | 'rotation_in_progress'
  | 'no_rotation'
  | 'malformed_header'
  | 'timestamp_out_of_range'
  | 'signature_mismatch';

/** Every refusal carries a stable code; callers branch on the code, never on the message. */
export class WebhookError extends Error {
  readonly code: WebhookErrorCode;

  constructor(code: WebhookErrorCode, message: string) {
    super(message);
    this.name = 'WebhookError';
    this.code = code;
  }
}
