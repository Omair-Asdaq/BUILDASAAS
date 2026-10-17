import { parseCsv } from './csv.js';
import { columnFor, type Column } from './schema.js';

export interface PreviewColumn {
  /** The header as written, trimmed. */
  readonly header: string;
  /** The column it will be imported into, or `null` when it will not be imported. */
  readonly column: Column | null;
  /** The first non-blank values of this column, at most `samples` of them. */
  readonly samples: readonly string[];
}

/** What the user sees before importing: how each header maps, with a few values from the first rows. */
export function previewMapping(text: string, samples = 3): PreviewColumn[] {
  const [header, ...rows] = parseCsv(text);
  if (header === undefined) {
    return [];
  }
  return header.fields.map((name, index) => ({
    header: name.trim(),
    column: columnFor(name),
    samples: rows
      .map((row) => (row.fields[index] ?? '').trim())
      .filter((value) => value !== '')
      .slice(0, samples),
  }));
}

/** Header names that will not be imported, so the user can rename them before importing. */
export function unmappedHeaders(text: string): string[] {
  return previewMapping(text, 0)
    .filter((column) => column.column === null)
    .map((column) => column.header);
}
