/** Masks card numbers in a log line before it is written, keeping the last four digits. */
export function maskCardNumbers(line: string): string {
  return line.replace(/\b\d{16}\b/g, (digits) => `${'*'.repeat(12)}${digits.slice(12)}`);
}
