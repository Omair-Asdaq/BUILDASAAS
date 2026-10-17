import { csvField } from './csv.js';
import type { ImportReport, RowError } from './importer.js';

/** `Imported 4 rows: 2 created, 1 updated, 0 unchanged, 1 skipped`, then one line per error. */
export function renderReport(report: ImportReport): string {
  const summary =
    `Imported ${String(report.rows)} row${report.rows === 1 ? '' : 's'}: ` +
    `${String(report.created)} created, ${String(report.updated)} updated, ` +
    `${String(report.unchanged)} unchanged, ${String(report.skipped)} skipped`;
  const lines = report.errors.map((error) => `  line ${String(error.line)}${columnLabel(error)}: ${error.message}`);
  const ignored =
    report.ignoredColumns.length === 0 ? [] : [`Columns not imported: ${report.ignoredColumns.join(', ')}`];
  return [summary, ...lines, ...ignored].join('\n');
}

function columnLabel(error: RowError): string {
  return error.column === null ? '' : ` (${error.column})`;
}

/** The errors as a CSV file the user can download: `line,column,message`, one row per error. */
export function errorsToCsv(report: ImportReport): string {
  const rows = report.errors.map((error) => [String(error.line), error.column ?? '', error.message]);
  return [['line', 'column', 'message'], ...rows].map((fields) => fields.map(csvField).join(',')).join('\n');
}
