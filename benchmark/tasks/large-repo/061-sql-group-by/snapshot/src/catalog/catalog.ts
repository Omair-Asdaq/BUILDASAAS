import { SqlError } from '../errors.js';
import { sameName } from '../schema/schema.js';
import type { TableSchema } from '../schema/schema.js';
import { Table } from '../storage/table.js';

/** The database's tables by name. Names compare case-insensitively. */
export class Catalog {
  private readonly tables = new Map<string, Table>();

  create(schema: TableSchema, ifNotExists = false): boolean {
    const key = schema.name.toLowerCase();
    if (this.tables.has(key)) {
      if (ifNotExists) {
        return false;
      }
      throw new SqlError('duplicate_table', `table ${schema.name} already exists`);
    }
    this.tables.set(key, new Table(schema));
    return true;
  }

  drop(name: string, ifExists = false): boolean {
    const key = name.toLowerCase();
    if (!this.tables.has(key)) {
      if (ifExists) {
        return false;
      }
      throw new SqlError('unknown_table', `no table named ${name}`);
    }
    this.tables.delete(key);
    return true;
  }

  get(name: string): Table {
    const table = this.tables.get(name.toLowerCase());
    if (table === undefined) {
      throw new SqlError('unknown_table', `no table named ${name}`);
    }
    return table;
  }

  has(name: string): boolean {
    return this.tables.has(name.toLowerCase());
  }

  names(): string[] {
    return [...this.tables.values()].map((table) => table.schema.name).sort((a, b) => a.localeCompare(b));
  }

  find(name: string): Table | undefined {
    for (const table of this.tables.values()) {
      if (sameName(table.schema.name, name)) {
        return table;
      }
    }
    return undefined;
  }
}
