import type { AuditRecord, Detail } from './events.js';
import type { RecordStore } from './store.js';

export const REDACTED = '[redacted]';

/** Details that identify a person. */
export const PERSONAL_DETAILS: readonly string[] = ['email', 'ip', 'phone', 'name'];

/** The details, with each of `keys` that is present replaced by `[redacted]`. */
export function redactDetails(
  details: Readonly<Record<string, Detail>>,
  keys: readonly string[] = PERSONAL_DETAILS,
): Record<string, Detail> {
  return Object.fromEntries(Object.entries(details).map(([key, value]) => [key, keys.includes(key) ? REDACTED : value]));
}

export interface ForgetReport {
  readonly subject: string;
  /** How many records had details redacted. */
  readonly redacted: number;
  /** The records it would have redacted but an active legal hold matches, in record order. */
  readonly held: string[];
}

/**
 * Forgets a person: every record they did or that was done to them has all its details redacted, unless an
 * active legal hold matches it. The records stay, so the log still shows that something happened, and when.
 */
export function forgetSubject(
  store: RecordStore,
  subject: string,
  isHeld: (record: AuditRecord) => boolean = () => false,
): ForgetReport {
  let redacted = 0;
  const held: string[] = [];
  for (const record of store.all()) {
    if (record.subject !== subject && record.actor !== subject) {
      continue;
    }
    const keys = Object.keys(record.details);
    if (keys.every((key) => record.details[key] === REDACTED)) {
      continue;
    }
    if (isHeld(record)) {
      held.push(record.id);
      continue;
    }
    store.replaceDetails(record.id, redactDetails(record.details, keys));
    redacted += 1;
  }
  return { subject, redacted, held };
}
