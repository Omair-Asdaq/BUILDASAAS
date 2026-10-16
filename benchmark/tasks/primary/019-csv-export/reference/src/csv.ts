// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
type Value = string | number | null | undefined;

function field(value: Value): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = typeof value === 'number' ? String(value) : value;
  if (typeof value === 'string' && /^[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: ReadonlyArray<Record<string, Value>>, columns: readonly string[]): string {
  if (columns.length === 0) {
    throw new RangeError('columns must not be empty');
  }
  const lines = [columns.join(','), ...rows.map((row) => columns.map((column) => field(row[column])).join(','))];
  return `${lines.join('\r\n')}\r\n`;
}
