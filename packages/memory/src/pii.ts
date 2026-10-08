const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const PHONE = /\+?\d[\d\s().-]{7,}\d/g;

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

/** Replaces detected PII with typed placeholders. */
export function redactPii(text: string): string {
  return bounded(text)
    .replace(new RegExp(EMAIL.source, 'g'), '[redacted-email]')
    .replace(new RegExp(PHONE.source, 'g'), '[redacted-phone]');
}
