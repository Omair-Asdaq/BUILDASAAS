import { MAX_COLUMNS, MAX_ROWS } from '../address/a1.js';
import type { CellRef } from '../address/a1.js';
import type { RangeRef } from '../address/range.js';
import type { Node } from './ast.js';

/** How references change; `null` turns the reference into `#REF!`. */
export interface ReferenceMapper {
  cell(ref: CellRef): CellRef | null;
  range(ref: RangeRef): RangeRef | null;
}

/** A copy of the formula with every reference passed through the mapper. Nodes without references are shared. */
export function mapReferences(node: Node, mapper: ReferenceMapper): Node {
  switch (node.type) {
    case 'cell': {
      const ref = mapper.cell(node.ref);
      return ref === null ? { type: 'error', code: '#REF!' } : { type: 'cell', ref };
    }
    case 'range': {
      const ref = mapper.range(node.ref);
      return ref === null ? { type: 'error', code: '#REF!' } : { type: 'range', ref };
    }
    case 'call':
      return { ...node, args: node.args.map((arg) => mapReferences(arg, mapper)) };
    case 'unary':
    case 'percent':
      return { ...node, operand: mapReferences(node.operand, mapper) };
    case 'binary':
      return { ...node, left: mapReferences(node.left, mapper), right: mapReferences(node.right, mapper) };
    default:
      return node;
  }
}

function onSheet(ref: { sheet: string | null }, ownSheet: string, sheet: string): boolean {
  return (ref.sheet ?? ownSheet) === sheet;
}

/**
 * Rows `at` and below on `sheet` move down by `count` (inserted rows), or rows `at` to `at - count - 1` go
 * (deleted rows, `count` negative): references follow the cells they point at, and a reference to a deleted
 * cell is `#REF!`. A range loses its deleted rows, and is `#REF!` when none are left.
 */
export function shiftRows(node: Node, ownSheet: string, sheet: string, at: number, count: number): Node {
  const moveRow = (row: number): number | null => {
    if (row < at) {
      return row;
    }
    if (count >= 0) {
      return row + count;
    }
    return row < at - count ? null : row + count;
  };
  return mapReferences(node, {
    cell: (ref) => {
      if (!onSheet(ref, ownSheet, sheet)) {
        return ref;
      }
      const row = moveRow(ref.row);
      return row === null || row >= MAX_ROWS ? null : { ...ref, row };
    },
    range: (ref) => {
      if (!onSheet(ref, ownSheet, sheet)) {
        return ref;
      }
      let top = moveRow(ref.start.row);
      let bottom = moveRow(ref.end.row);
      if (count < 0) {
        top ??= at;
        bottom ??= at - 1;
        if (bottom < top) {
          return null;
        }
      }
      if (top === null || bottom === null || bottom >= MAX_ROWS) {
        return null;
      }
      return { ...ref, start: { ...ref.start, row: top }, end: { ...ref.end, row: bottom } };
    },
  });
}

/** References to sheet `from` name `to` instead. */
export function renameSheetIn(node: Node, from: string, to: string): Node {
  return mapReferences(node, {
    cell: (ref) => (ref.sheet === from ? { ...ref, sheet: to } : ref),
    range: (ref) => (ref.sheet === from ? { ...ref, sheet: to } : ref),
  });
}

/** References to a deleted sheet become `#REF!`. */
export function dropSheet(node: Node, sheet: string): Node {
  return mapReferences(node, {
    cell: (ref) => (ref.sheet === sheet ? null : ref),
    range: (ref) => (ref.sheet === sheet ? null : ref),
  });
}

/**
 * A formula copied `rows` down and `cols` across: relative parts of every reference move with it, absolute
 * (`$`) parts stay. A reference moved off the grid is `#REF!`.
 */
export function offsetFormula(node: Node, rows: number, cols: number): Node {
  const move = (ref: CellRef): CellRef | null => {
    const row = ref.absRow ? ref.row : ref.row + rows;
    const col = ref.absCol ? ref.col : ref.col + cols;
    return row < 0 || col < 0 || row >= MAX_ROWS || col >= MAX_COLUMNS ? null : { ...ref, row, col };
  };
  return mapReferences(node, {
    cell: move,
    range: (ref) => {
      const start = move(ref.start);
      const end = move(ref.end);
      return start === null || end === null ? null : { ...ref, start, end };
    },
  });
}
