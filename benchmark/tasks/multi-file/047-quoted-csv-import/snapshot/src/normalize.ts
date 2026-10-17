/** Emails are compared and stored lowercased and trimmed. */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value);
}

/** Digits only, keeping a leading `+`: `+44 (20) 7946-0018` becomes `+442079460018`. */
export function normalizePhone(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') {
    return '';
  }
  const digits = trimmed.replace(/\D/g, '');
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

/** A phone number has 7 to 15 digits. */
export function isPhone(value: string): boolean {
  const digits = value.replace(/^\+/, '');
  return /^\d{7,15}$/.test(digits);
}

/** Names and companies: trimmed, with runs of whitespace collapsed to one space. */
export function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

/** `VIP; lead;vip` becomes `['lead', 'vip']`: split on semicolons, trimmed, lowercased, unique, sorted. */
export function parseTags(value: string): string[] {
  const tags = value
    .split(';')
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag !== '');
  return [...new Set(tags)].sort();
}
