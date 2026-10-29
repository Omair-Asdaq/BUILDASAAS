import { SqlError } from '../errors.js';
import { primaryKeyIndex } from '../schema/schema.js';
import type { TableSchema } from '../schema/schema.js';
import { coerce } from '../schema/types.js';
import type { Value } from '../values.js';
import { PrimaryKeyIndex } from './primary-key-index.js';

export interface StoredRow {
  readonly id: number;
  values: Value[];
}

/** A copy of a table's rows, to put back later. */
export interface TableState {
  readonly rows: readonly StoredRow[];
  readonly nextId: number;
}

/**
 * A table's rows in insertion order. Every write is checked against the schema (types, NOT NULL, primary
 * key) before it changes anything: a statement that fails leaves the table as it was.
 */
export class Table {
  private readonly stored: StoredRow[] = [];
  private nextId = 1;
  private keyIndex: PrimaryKeyIndex | null;
  private readonly keyColumn: number | null;

  constructor(readonly schema: TableSchema) {
    this.keyColumn = primaryKeyIndex(schema);
    this.keyIndex = this.keyColumn === null ? null : new PrimaryKeyIndex(schema.name);
  }

  get rows(): readonly StoredRow[] {
    return this.stored;
  }

  get size(): number {
    return this.stored.length;
  }

  /** The values as the table would store them, refusing anything the schema forbids. */
  prepare(values: readonly Value[]): Value[] {
    if (values.length !== this.schema.columns.length) {
      throw new SqlError('type_error', `${this.schema.name} has ${this.schema.columns.length} columns, not ${values.length}`);
    }
    return this.schema.columns.map((column, index) => {
      const value = coerce(values[index] ?? null, column.type, column.name);
      if (value === null && column.notNull) {
        throw new SqlError('not_null_violation', `${this.schema.name}.${column.name} cannot be NULL`);
      }
      return value;
    });
  }

  /** Inserts several rows, all or none. */
  insertAll(rows: readonly (readonly Value[])[]): number {
    const prepared = rows.map((values) => this.prepare(values));
    if (this.keyColumn !== null && this.keyIndex !== null) {
      const seen = new PrimaryKeyIndex(this.schema.name);
      prepared.forEach((values, index) => {
        const key = values[this.keyColumn as number] ?? null;
        this.keyIndex?.check(key);
        seen.add(key, index);
      });
    }
    for (const values of prepared) {
      const row: StoredRow = { id: this.nextId++, values };
      this.stored.push(row);
      if (this.keyColumn !== null) {
        this.keyIndex?.add(values[this.keyColumn] ?? null, row.id);
      }
    }
    return prepared.length;
  }

  /** Replaces the values of the given rows, all or none. */
  updateAll(changes: readonly { id: number; values: readonly Value[] }[]): number {
    const prepared = changes.map((change) => ({ id: change.id, values: this.prepare(change.values) }));
    if (this.keyColumn !== null && this.keyIndex !== null) {
      const column = this.keyColumn;
      const changed = new Set(prepared.map((change) => change.id));
      const keys = new PrimaryKeyIndex(this.schema.name);
      for (const row of this.stored) {
        if (!changed.has(row.id)) {
          keys.add(row.values[column] ?? null, row.id);
        }
      }
      for (const change of prepared) {
        keys.add(change.values[column] ?? null, change.id);
      }
    }
    const byId = new Map(this.stored.map((row) => [row.id, row]));
    for (const change of prepared) {
      const row = byId.get(change.id);
      if (row === undefined) {
        continue;
      }
      if (this.keyColumn !== null) {
        this.keyIndex?.remove(row.values[this.keyColumn] ?? null);
      }
      row.values = change.values;
    }
    if (this.keyColumn !== null) {
      for (const change of prepared) {
        this.keyIndex?.add(change.values[this.keyColumn] ?? null, change.id);
      }
    }
    return prepared.length;
  }

  saveState(): TableState {
    return { rows: this.stored.map((row) => ({ id: row.id, values: [...row.values] })), nextId: this.nextId };
  }

  /** Puts back rows saved earlier, and rebuilds the primary key index from them. */
  restoreState(state: TableState): void {
    this.stored.splice(0, this.stored.length, ...state.rows.map((row) => ({ id: row.id, values: [...row.values] })));
    this.nextId = state.nextId;
    if (this.keyColumn !== null) {
      const fresh = new PrimaryKeyIndex(this.schema.name);
      for (const row of this.stored) {
        fresh.add(row.values[this.keyColumn] ?? null, row.id);
      }
      this.keyIndex = fresh;
    }
  }

  deleteAll(ids: ReadonlySet<number>): number {
    let removed = 0;
    for (let index = this.stored.length - 1; index >= 0; index -= 1) {
      const row = this.stored[index] as StoredRow;
      if (ids.has(row.id)) {
        if (this.keyColumn !== null) {
          this.keyIndex?.remove(row.values[this.keyColumn] ?? null);
        }
        this.stored.splice(index, 1);
        removed += 1;
      }
    }
    return removed;
  }
}
