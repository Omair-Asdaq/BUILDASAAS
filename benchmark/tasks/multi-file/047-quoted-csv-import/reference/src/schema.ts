import { ImportError } from './errors.js';

export const COLUMNS = ['email', 'first_name', 'last_name', 'phone', 'company', 'tags', 'notes'] as const;
export type Column = (typeof COLUMNS)[number];

/** Header names, after `headerKey`, that name each column. */
const ALIASES: Record<string, Column> = {
  'email': 'email',
  'e-mail': 'email',
  'email address': 'email',
  'first name': 'first_name',
  'firstname': 'first_name',
  'given name': 'first_name',
  'last name': 'last_name',
  'lastname': 'last_name',
  'surname': 'last_name',
  'family name': 'last_name',
  'phone': 'phone',
  'phone number': 'phone',
  'mobile': 'phone',
  'company': 'company',
  'organization': 'company',
  'organisation': 'company',
  'tags': 'tags',
  'labels': 'tags',
  'notes': 'notes',
  'note': 'notes',
  'comments': 'notes',
};

/** `  First_Name ` and `first   name` are the same header: lowercase, underscores as spaces, spaces collapsed. */
export function headerKey(name: string): string {
  return name.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

export function columnFor(name: string): Column | null {
  return ALIASES[headerKey(name)] ?? null;
}

export interface HeaderMap {
  /** For each field position, the column it holds, or `null` when the column is not imported. */
  readonly columns: readonly (Column | null)[];
  /** Header names that are not imported, as written. */
  readonly ignored: readonly string[];
}

export function mapHeader(fields: readonly string[]): HeaderMap {
  const columns = fields.map(columnFor);
  const seen = new Set<Column>();
  for (const column of columns) {
    if (column === null) {
      continue;
    }
    if (seen.has(column)) {
      throw new ImportError('duplicate_column', `the header names the ${column} column twice`);
    }
    seen.add(column);
  }
  if (!seen.has('email')) {
    throw new ImportError('missing_column', 'the header has no email column');
  }
  return { columns, ignored: fields.filter((_, index) => columns[index] === null) };
}

export type RawRecord = Partial<Record<Column, string>>;

/** The row's values by column; a column the header does not have is absent. */
export function recordFrom(header: HeaderMap, fields: readonly string[]): RawRecord {
  const record: RawRecord = {};
  header.columns.forEach((column, index) => {
    if (column !== null) {
      record[column] = fields[index] ?? '';
    }
  });
  return record;
}
