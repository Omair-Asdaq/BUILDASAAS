export function toCsv(
  rows: ReadonlyArray<Record<string, string | number | null | undefined>>,
  columns: readonly string[],
): string {
  if (columns.length === 0) {
    throw new RangeError('columns must not be empty');
  }

  const escapeField = (field: string): string => {
    if (field.includes(',') || field.includes('"') || field.includes('\r') || field.includes('\n')) {
      return '"' + field.replace(/"/g, '""') + '"';
    }
    return field;
  };

  const formatValue = (value: string | number | null | undefined): string => {
    if (value === null || value === undefined) {
      return '';
    }
    if (typeof value === 'number') {
      return String(value);
    }
    let field = value;
    if (field.startsWith('=') || field.startsWith('+') || field.startsWith('-') || field.startsWith('@')) {
      field = "'" + field;
    }
    return escapeField(field);
  };

  const header = columns.map(escapeField).join(',');
  const lines = [header];
  for (const row of rows) {
    lines.push(columns.map((column) => formatValue(row[column])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
