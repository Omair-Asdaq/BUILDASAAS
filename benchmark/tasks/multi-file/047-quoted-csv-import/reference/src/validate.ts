import { isEmail, isPhone, normalizeEmail, normalizePhone, normalizeText, parseTags } from './normalize.js';
import type { Column, RawRecord } from './schema.js';

export interface Issue {
  readonly column: Column | null;
  readonly message: string;
}

/** A row's values, cleaned: empty strings for what the row does not give. */
export interface CleanRecord {
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly phone: string;
  readonly company: string;
  readonly tags: readonly string[];
  /** Free text: line breaks as `\n`, the ends trimmed. */
  readonly notes: string;
}

const MAX_TEXT = 100;
const MAX_TAGS = 20;

/** The cleaned record, or `null` with the issues that make the row unacceptable. */
export function cleanRecord(raw: RawRecord): { record: CleanRecord | null; issues: Issue[] } {
  const issues: Issue[] = [];
  const email = normalizeEmail(raw.email ?? '');
  if (email === '') {
    issues.push({ column: 'email', message: 'an email address is required' });
  } else if (!isEmail(email)) {
    issues.push({ column: 'email', message: `'${email}' is not an email address` });
  }
  const phone = normalizePhone(raw.phone ?? '');
  if (phone !== '' && !isPhone(phone)) {
    issues.push({ column: 'phone', message: `'${(raw.phone ?? '').trim()}' is not a phone number` });
  }
  const text = (column: 'first_name' | 'last_name' | 'company'): string => {
    const value = normalizeText(raw[column] ?? '');
    if (value.length > MAX_TEXT) {
      issues.push({ column, message: `longer than ${String(MAX_TEXT)} characters` });
    }
    return value;
  };
  const firstName = text('first_name');
  const lastName = text('last_name');
  const company = text('company');
  const tags = parseTags(raw.tags ?? '');
  if (tags.length > MAX_TAGS) {
    issues.push({ column: 'tags', message: `more than ${String(MAX_TAGS)} tags` });
  }
  const notes = (raw.notes ?? '').replace(/\r\n/g, '\n').trim();
  if (issues.length > 0) {
    return { record: null, issues };
  }
  return { record: { email, firstName, lastName, phone, company, tags, notes }, issues };
}
