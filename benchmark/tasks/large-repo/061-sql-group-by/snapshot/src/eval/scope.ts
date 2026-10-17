import { SqlError } from '../errors.js';
import { sameName } from '../schema/schema.js';
import type { Value } from '../values.js';

/** One table in a query's FROM clause, under the name the query uses for it. */
export interface Source {
  /** The alias, or the table name when there is none. */
  readonly name: string;
  readonly table: string;
  readonly columns: readonly string[];
}

export interface ColumnBinding {
  readonly source: number;
  readonly column: number;
}

/** Which source and column each name in a query refers to. */
export class Scope {
  constructor(readonly sources: readonly Source[]) {
    const seen = new Set<string>();
    for (const source of sources) {
      const key = source.name.toLowerCase();
      if (seen.has(key)) {
        throw new SqlError('ambiguous_column', `the name ${source.name} is used for two tables; give one an alias`);
      }
      seen.add(key);
    }
  }

  /**
   * A column reference: `table.name` must name a source and one of its columns; a bare `name` must match
   * exactly one column across every source.
   */
  resolve(table: string | null, name: string): ColumnBinding {
    if (table !== null) {
      const source = this.sources.findIndex((candidate) => sameName(candidate.name, table));
      if (source === -1) {
        throw new SqlError('unknown_column', `no table named ${table} in this query`);
      }
      const column = (this.sources[source] as Source).columns.findIndex((candidate) => sameName(candidate, name));
      if (column === -1) {
        throw new SqlError('unknown_column', `${table} has no column ${name}`);
      }
      return { source, column };
    }
    const matches: ColumnBinding[] = [];
    this.sources.forEach((source, sourceIndex) => {
      source.columns.forEach((column, columnIndex) => {
        if (sameName(column, name)) {
          matches.push({ source: sourceIndex, column: columnIndex });
        }
      });
    });
    if (matches.length === 0) {
      throw new SqlError('unknown_column', `no column named ${name}`);
    }
    if (matches.length > 1) {
      throw new SqlError('ambiguous_column', `column ${name} is in more than one table; qualify it`);
    }
    return matches[0] as ColumnBinding;
  }
}

/** One combination of rows, one per source; `null` for the missing side of a LEFT JOIN. */
export type Frame = readonly (readonly Value[] | null)[];

export function readColumn(frame: Frame, binding: ColumnBinding): Value {
  const row = frame[binding.source];
  return row === null || row === undefined ? null : (row[binding.column] ?? null);
}
