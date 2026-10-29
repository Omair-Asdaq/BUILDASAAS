import { StockError } from '../errors.js';

/** RFC 4180 CSV: quoted fields, doubled quotes inside them, CRLF or LF line ends; the first row is the header. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    if (!(row.length === 1 && row[0] === '')) {
      rows.push(row);
    }
    row = [];
  };
  while (index < text.length) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 2;
        continue;
      }
      if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      index += 1;
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      endField();
    } else if (char === '\n' || char === '\r') {
      endRow();
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
    } else {
      field += char;
    }
    index += 1;
  }
  if (quoted) {
    throw new StockError('invalid_input', 'a quoted CSV field is not closed');
  }
  if (field !== '' || row.length > 0) {
    endRow();
  }
  const [header, ...body] = rows;
  if (header === undefined) {
    return [];
  }
  return body.map((cells, number) => {
    if (cells.length !== header.length) {
      throw new StockError('invalid_input', `CSV row ${number + 2} has ${cells.length} fields, the header ${header.length}`);
    }
    return Object.fromEntries(header.map((name, column) => [name.trim(), (cells[column] as string).trim()]));
  });
}

export function formatCsv(header: readonly string[], rows: readonly (readonly (string | number)[])[]): string {
  const quote = (value: string | number) => {
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [header, ...rows].map((row) => row.map(quote).join(',')).join('\n') + '\n';
}
