/** The corrected implementation. */

export function toCsv(rows: readonly (readonly string[])[]): string {
  const cell = (value: string): string => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}
