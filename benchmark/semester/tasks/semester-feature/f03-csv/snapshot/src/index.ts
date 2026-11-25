/** An authored feature spec: csv (toCsv), hidden acceptance. */

export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.join(',')).join('\n');
}
