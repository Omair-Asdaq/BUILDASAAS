export interface Row {
  readonly id: string;
  readonly amount: number;
}

/** A tiny in-memory store: rows keyed by id, read back in id order. */
export class Store {
  private readonly rows = new Map<string, Row>();

  add(row: Row): void {
    this.rows.set(row.id, row);
  }

  all(): Row[] {
    return [...this.rows.values()].sort((left, right) => (left.id < right.id ? -1 : 1));
  }
}
