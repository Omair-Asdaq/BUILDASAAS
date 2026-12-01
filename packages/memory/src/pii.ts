const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
/**
 * A phone number: ten or more digits, joined only by separators, with no letter inside the run.
 *
 * Both the digit count and the letter-free run are load-bearing. The previous pattern
 * (`\+?\d[\d\s().-]{7,}\d`) matched any digit-rich run eight characters long, so a UUID's tail —
 * `…85a93247-cd88-4017-9de5…` contains `88-4017-9` — read as a phone number; only some UUIDs do,
 * which is why the failure was intermittent. A UUID segment is four hex digits, so two adjacent
 * segments can never reach ten digits without a letter interrupting them.
 */
const PHONE = /(?<![0-9a-z])\+?[0-9](?:[\s().-]{0,3}[0-9]){9,}(?![0-9a-z])/gi;

/** Cap the text scanned so a hostile megabyte cannot stall the detector. */
export const MAX_PII_SCAN_CHARS = 20_000;

function bounded(text: string): string {
  return text.length > MAX_PII_SCAN_CHARS ? text.slice(0, MAX_PII_SCAN_CHARS) : text;
}

/** Heuristic PII detection used to tag records at write time. */
export function containsPii(text: string): boolean {
  const sample = bounded(text);
  return new RegExp(EMAIL.source).test(sample) || new RegExp(PHONE.source).test(sample);
}

/**
 * Replaces detected PII with typed placeholders.
 *
 * The WHOLE string is redacted. Only *detection* is bounded ({@link MAX_PII_SCAN_CHARS}), and even
 * that bound is a performance guard, never a licence to return truncated text: `redactPii` is what a
 * caller stores or forwards, so truncating at the cap would silently drop every character past it.
 */
export function redactPii(text: string): string {
  return text
    .replace(new RegExp(EMAIL.source, 'g'), '[redacted-email]')
    .replace(new RegExp(PHONE.source, 'g'), '[redacted-phone]');
}
