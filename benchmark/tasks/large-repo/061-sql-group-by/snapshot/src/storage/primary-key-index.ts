import { SqlError } from '../errors.js';
import { formatValue, valueKey } from '../values.js';
import type { Value } from '../values.js';

/** The rows of a table by their primary key value, so a duplicate key is refused without a scan. */
export class PrimaryKeyIndex {
  private readonly rows = new Map<string, number>();

  constructor(private readonly table: string) {}

  check(value: Value, exceptRow: number | null = null): void {
    const existing = this.rows.get(valueKey(value));
    if (existing !== undefined && existing !== exceptRow) {
      throw new SqlError('primary_key_violation', `${this.table} already has a row with key ${formatValue(value)}`);
    }
  }

  add(value: Value, rowId: number): void {
    this.check(value);
    this.rows.set(valueKey(value), rowId);
  }

  remove(value: Value): void {
    this.rows.delete(valueKey(value));
  }

  find(value: Value): number | undefined {
    return this.rows.get(valueKey(value));
  }

  get size(): number {
    return this.rows.size;
  }
}
