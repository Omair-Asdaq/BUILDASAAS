const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
/**
 * A phone number: ten or more digits, joined only by separators, with no letter inside the run.
 *
 * Both the digit count and the letter-free run are load-bearing. The previous pattern
 * (`\+?\d[\d\s().-]{7,}\d`) matched any digit-rich run eight characters long, so a UUID's tail —
 * `…85a93247-cd88-4017-9de5…` contains `88-4017-9` — read as a phone number; only some UUIDs do,
 * which is why the failure was intermittent.
 *
 * A UUID is *not* a phone number, but it is built from digit runs this pattern accepts: four-digit
 * groups joined by `-`, and a twelve-hex-digit tail that is twelve adjacent digits when none of them
 * is a letter. Separating the two by regex shape does not work — every guard that excluded a UUID
 * also started missing real numbers such as `(555)123-4567`, and one shape still slipped through.
 * They are separated structurally instead, in {@link withoutUuids}: detection runs on text whose
 * UUIDs have been lifted out. Measured before this change, 2,319 of 200,000 random UUIDs (1.16%)
 * were tagged as personal data and had six digits replaced with `[redacted-phone]`.
 */
const PHONE = /(?<![0-9a-z])\+?[0-9](?:[\s().-]{0,3}[0-9]){9,}(?![0-9a-z])/gi;

/** A canonical UUID — the hyphenated 8-4-4-4-12 form these stores write. */
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** A placeholder is a run of `x` the length of the UUID it stands in for. */
const PLACEHOLDER = /x+/g;

/**
 * Runs `fn` over `text` with every UUID swapped for a same-length run of `x`, then puts the originals
 * back in `fn`'s result. `x` is excluded by both of `PHONE`'s boundaries, so a placeholder can
 * neither be read as a phone number nor cut one in half.
 */
function withoutUuids<Result>(
  text: string,
  fn: (masked: string, restore: (value: string) => string) => Result,
): Result {
  const ids: string[] = [];
  const masked = text.replace(UUID, (match) => {
    ids.push(match);
    return 'x'.repeat(match.length);
  });
  const restore = (value: string): string => {
    if (ids.length === 0) {
      return value;
    }
    let next = 0;
    return value.replace(PLACEHOLDER, (run) => {
      const original = ids[next];
      // A placeholder is exactly as long as the UUID it replaced; any other run of `x` is the
      // caller's own text and must survive untouched.
      if (original !== undefined && run.length === original.length) {
        next += 1;
        return original;
      }
      return run;
    });
  };
  return fn(masked, restore);
}

/** Cap the text scanned so a hostile megabyte cannot stall the detector. */
export const MAX_PII_SCAN_CHARS = 20_000;

function bounded(text: string): string {
  return text.length > MAX_PII_SCAN_CHARS ? text.slice(0, MAX_PII_SCAN_CHARS) : text;
}

/** Heuristic PII detection used to tag records at write time. */
export function containsPii(text: string): boolean {
  const sample = bounded(text);
  if (new RegExp(EMAIL.source).test(sample)) {
    return true;
  }
  return withoutUuids(sample, (masked) => new RegExp(PHONE.source).test(masked));
}

/**
 * Replaces detected PII with typed placeholders.
 *
 * The WHOLE string is redacted. Only *detection* is bounded ({@link MAX_PII_SCAN_CHARS}), and even
 * that bound is a performance guard, never a licence to return truncated text: `redactPii` is what a
 * caller stores or forwards, so truncating at the cap would silently drop every character past it.
 *
 * A UUID is an identifier, not personal data, so it survives byte-for-byte.
 */
export function redactPii(text: string): string {
  const emailRedacted = text.replace(new RegExp(EMAIL.source, 'g'), '[redacted-email]');
  return withoutUuids(emailRedacted, (masked, restore) => {
    // Redact on the MASKED text and restore only after the phone pass, so a restored UUID can never
    // be re-scanned as a phone number.
    const redacted = masked.replace(new RegExp(PHONE.source, 'g'), '[redacted-phone]');
    return restore(redacted);
  });
}
