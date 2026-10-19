/** Every refusal in the tracker: a stable `code` callers branch on, and a message for people. */
export type TrackerErrorCode =
  | 'not_found'
  | 'invalid_input'
  | 'duplicate'
  | 'task_completed'
  | 'not_deleted'
  | 'restore_window_closed';

export class TrackerError extends Error {
  readonly code: TrackerErrorCode;

  constructor(code: TrackerErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'TrackerError';
  }
}

/** A required piece of text: trimmed, and between 1 and `max` characters. */
export function requireText(value: string, field: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > max) {
    throw new TrackerError('invalid_input', `${field} must be 1 to ${String(max)} characters`);
  }
  return trimmed;
}

export function notFound(kind: string, id: string): TrackerError {
  return new TrackerError('not_found', `no ${kind} ${id}`);
}
