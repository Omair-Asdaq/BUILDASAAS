/** Repeated-pattern pair 9, surface b: deduplication reorders the input. */

export function uniqueEmails(emails: readonly string[]): readonly string[] {
  return [...new Set(emails)].sort();
}
