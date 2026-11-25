/** An authored feature spec: csv (toCsv), hidden acceptance. */

export function toCsvV2(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.join(',')).join('\n');
}
