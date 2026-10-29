import type { Catalog } from '../catalog/catalog.js';
import type { Table, TableState } from './table.js';

/**
 * A copy of every table's rows, taken before a transaction and put back if it fails. Schemas are not
 * covered: CREATE and DROP inside a transaction are not undone.
 */
export class CatalogSnapshot {
  private readonly saved = new Map<Table, TableState>();

  constructor(catalog: Catalog) {
    for (const name of catalog.names()) {
      const table = catalog.get(name);
      this.saved.set(table, table.saveState());
    }
  }

  restore(): void {
    for (const [table, state] of this.saved) {
      table.restoreState(state);
    }
  }
}
