import type { ImportReport } from './importer.js';

export interface ImportRecord {
  readonly at: number;
  readonly fileName: string;
  readonly rows: number;
  readonly created: number;
  readonly updated: number;
  readonly skipped: number;
  readonly errors: number;
}

/** The imports a workspace has run, for the import page's history panel. */
export class ImportHistory {
  private readonly records: ImportRecord[] = [];
  private readonly clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  add(fileName: string, report: ImportReport): ImportRecord {
    const record = {
      at: this.clock(),
      fileName,
      rows: report.rows,
      created: report.created,
      updated: report.updated,
      skipped: report.skipped,
      errors: report.errors.length,
    };
    this.records.push(record);
    return record;
  }

  /** Newest first. */
  all(): ImportRecord[] {
    return [...this.records].reverse();
  }

  last(): ImportRecord | undefined {
    return this.records.at(-1);
  }

  totals(): { imports: number; rows: number; created: number; updated: number; skipped: number } {
    return this.records.reduce(
      (total, record) => ({
        imports: total.imports + 1,
        rows: total.rows + record.rows,
        created: total.created + record.created,
        updated: total.updated + record.updated,
        skipped: total.skipped + record.skipped,
      }),
      { imports: 0, rows: 0, created: 0, updated: 0, skipped: 0 },
    );
  }
}
