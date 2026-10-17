export interface Row {
  readonly key: string;
  /** The text to show, already masked for a secret. */
  readonly shown: string;
  readonly where: string;
  /** The keys and variables the value refers to. */
  readonly via?: readonly string[];
}

function escaped(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
}

/** `database.url = ******  (app.conf:3 via database.host)`, the `=` aligned, line breaks and tabs escaped. */
export function describeConfig(rows: readonly Row[]): string {
  const width = Math.max(0, ...rows.map((row) => row.key.length));
  return rows
    .map((row) => {
      const via = row.via === undefined || row.via.length === 0 ? '' : ` via ${row.via.join(', ')}`;
      return `${row.key.padEnd(width)} = ${escaped(row.shown)}  (${row.where}${via})`;
    })
    .join('\n');
}
