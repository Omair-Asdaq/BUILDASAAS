import { formatAddress } from '../address/a1.js';
import { quoteSheet } from '../address/a1.js';
import type { Node } from '../formula/ast.js';
import { printFormula } from '../formula/printer.js';
import { offsetFormula } from '../formula/rewrite.js';
import type { Input } from './input.js';
import type { Workbook } from './workbook.js';

export interface Clip {
  readonly rows: number;
  readonly cols: number;
  /** Where the copied range started: pasting moves formulas by the distance from here. */
  readonly origin: { readonly row: number; readonly col: number };
  readonly cells: readonly { readonly row: number; readonly col: number; readonly input: string | null; readonly formula: Node | null }[];
}

/** The inputs of a range, empty cells included, ready to paste elsewhere. */
export function copy(workbook: Workbook, address: string): Clip {
  const { sheet, range } = workbook.locateRange(address);
  const cells: Clip['cells'][number][] = [];
  for (let row = range.start.row; row <= range.end.row; row += 1) {
    for (let col = range.start.col; col <= range.end.col; col += 1) {
      const cell = workbook.cellAt({ sheet, row, col });
      cells.push({ row: row - range.start.row, col: col - range.start.col, input: cell?.input ?? null, formula: cell?.formula ?? null });
    }
  }
  return {
    rows: range.end.row - range.start.row + 1,
    cols: range.end.col - range.start.col + 1,
    origin: { row: range.start.row, col: range.start.col },
    cells,
  };
}

/**
 * Pastes a clip with its top-left cell at `target`. Formulas move their relative references by the
 * distance pasted; a reference moved off the sheet is `#REF!`. The paste is one edit (one undo step).
 */
export function paste(workbook: Workbook, clip: Clip, target: string): void {
  const at = workbook.locate(target);
  const rows = at.row - clip.origin.row;
  const cols = at.col - clip.origin.col;
  const entries: [string, Input][] = clip.cells.map((cell) => {
    const address = `${quoteSheet(at.sheet)}!${formatAddress(at.row + cell.row, at.col + cell.col)}`;
    if (cell.formula !== null) {
      return [address, `=${printFormula(offsetFormula(cell.formula, rows, cols))}`];
    }
    return [address, cell.input];
  });
  workbook.setCells(entries);
}
