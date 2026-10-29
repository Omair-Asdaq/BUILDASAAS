import { formatAddress } from '../address/a1.js';
import { isError } from '../values.js';
import type { ErrorCode } from '../values.js';
import type { Workbook } from '../model/workbook.js';

export interface ErrorReport {
  readonly total: number;
  readonly byCode: Readonly<Partial<Record<ErrorCode, number>>>;
  /** Sheet-qualified addresses of the cells holding errors, in workbook order. */
  readonly cells: readonly string[];
}

/** Every error value in the workbook, counted by code. */
export function errorReport(workbook: Workbook): ErrorReport {
  const byCode: Partial<Record<ErrorCode, number>> = {};
  const cells: string[] = [];
  for (const sheet of workbook.sheetNames()) {
    for (const { row, col, cell } of workbook.sheet(sheet).entries()) {
      if (isError(cell.value)) {
        byCode[cell.value.code] = (byCode[cell.value.code] ?? 0) + 1;
        cells.push(`${sheet}!${formatAddress(row, col)}`);
      }
    }
  }
  return { total: cells.length, byCode, cells };
}
