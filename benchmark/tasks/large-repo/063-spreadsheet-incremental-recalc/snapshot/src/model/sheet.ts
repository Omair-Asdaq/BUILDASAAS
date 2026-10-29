import { MAX_COLUMNS, formatAddress } from '../address/a1.js';
import type { RangeRef } from '../address/range.js';
import type { Node } from '../formula/ast.js';
import type { CellValue } from '../values.js';

/** A cell that holds something. An empty cell is not stored. */
export interface Cell {
  /** What was typed, as it reads back: a formula's text is printed from its parsed form. */
  input: string;
  formula: Node | null;
  value: CellValue;
}

/** A cell's position as one number: sorting these sorts by row, then column. */
export function positionOf(row: number, col: number): number {
  return row * MAX_COLUMNS + col;
}

export function rowOf(position: number): number {
  return Math.floor(position / MAX_COLUMNS);
}

export function colOf(position: number): number {
  return position % MAX_COLUMNS;
}

export class Sheet {
  private readonly cells = new Map<number, Cell>();

  constructor(public name: string) {}

  get(row: number, col: number): Cell | undefined {
    return this.cells.get(positionOf(row, col));
  }

  set(row: number, col: number, cell: Cell): void {
    this.cells.set(positionOf(row, col), cell);
  }

  delete(row: number, col: number): boolean {
    return this.cells.delete(positionOf(row, col));
  }

  /** Every stored cell, by row and then column. */
  entries(): { row: number; col: number; cell: Cell }[] {
    return [...this.cells.entries()].sort(([a], [b]) => a - b).map(([position, cell]) => ({ row: rowOf(position), col: colOf(position), cell }));
  }

  /** Every stored cell that holds a formula, by row and then column. */
  formulas(): { row: number; col: number; cell: Cell }[] {
    return this.entries().filter((entry) => entry.cell.formula !== null);
  }

  get size(): number {
    return this.cells.size;
  }

  clear(): void {
    this.cells.clear();
  }

  /** The smallest range holding every stored cell; `null` for an empty sheet. */
  usedRange(): RangeRef | null {
    const entries = this.entries();
    if (entries.length === 0) {
      return null;
    }
    const rows = entries.map((entry) => entry.row);
    const cols = entries.map((entry) => entry.col);
    const corner = (row: number, col: number) => ({ sheet: null, row, col, absRow: false, absCol: false });
    return { sheet: this.name, start: corner(Math.min(...rows), Math.min(...cols)), end: corner(Math.max(...rows), Math.max(...cols)) };
  }

  describe(): string {
    const range = this.usedRange();
    return range === null ? `${this.name}: empty` : `${this.name}: ${this.size} cells in ${formatAddress(range.start.row, range.start.col)}:${formatAddress(range.end.row, range.end.col)}`;
  }
}
