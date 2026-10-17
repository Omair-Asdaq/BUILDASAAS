export interface Row {
  readonly key: string;
  /** The text to show, already masked for a secret. */
  readonly shown: string;
  readonly where: string;
}

function escaped(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
}

/** `database.host = db.internal  (app.conf:3)`, the `=` aligned, line breaks and tabs escaped. */
export function describeConfig(rows: readonly Row[]): string {
  const width = Math.max(0, ...rows.map((row) => row.key.length));
  return rows.map((row) => `${row.key.padEnd(width)} = ${escaped(row.shown)}  (${row.where})`).join('\n');
}
