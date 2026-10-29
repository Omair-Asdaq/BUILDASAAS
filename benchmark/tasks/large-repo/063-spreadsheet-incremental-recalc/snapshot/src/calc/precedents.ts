import { cellKey } from '../address/key.js';
import { cellsOf } from '../address/range.js';
import type { RangeRef } from '../address/range.js';
import type { Node } from '../formula/ast.js';
import { referencesOf } from '../formula/references.js';

/** What it takes to turn a formula's references into cells. */
export interface ReferenceResolver {
  hasSheet(sheet: string): boolean;
  name(name: string): { readonly sheet: string; readonly range: RangeRef } | null;
}

/**
 * The cells a formula on `ownSheet` reads, as sheet-qualified keys, each once, in the order the formula
 * mentions them: single cells, every cell of every range, and the cells of the named ranges it uses.
 * References to sheets that do not exist, and names that are not defined, read no cells.
 */
export function precedentKeys(formula: Node, ownSheet: string, resolver: ReferenceResolver): string[] {
  const refs = referencesOf(formula);
  const keys = new Set<string>();
  const addRange = (sheet: string, range: RangeRef) => {
    if (!resolver.hasSheet(sheet)) {
      return;
    }
    for (const { row, col } of cellsOf(range)) {
      keys.add(cellKey(sheet, row, col));
    }
  };
  for (const ref of refs.cells) {
    const sheet = ref.sheet ?? ownSheet;
    if (resolver.hasSheet(sheet)) {
      keys.add(cellKey(sheet, ref.row, ref.col));
    }
  }
  for (const range of refs.ranges) {
    addRange(range.sheet ?? ownSheet, range);
  }
  for (const name of refs.names) {
    const named = resolver.name(name);
    if (named !== null) {
      addRange(named.sheet, named.range);
    }
  }
  return [...keys];
}

/** Whether a formula calls a volatile function. */
export function callsAny(formula: Node, isVolatile: (name: string) => boolean): boolean {
  return referencesOf(formula).functions.some(isVolatile);
}
