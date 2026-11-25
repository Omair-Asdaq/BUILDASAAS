/** The corrected implementation. */

export function uniqueEmails(emails: readonly string[]): readonly string[] {
  return [...new Set(emails)];
}
