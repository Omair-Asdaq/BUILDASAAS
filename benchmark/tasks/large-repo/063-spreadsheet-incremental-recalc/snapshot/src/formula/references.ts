import type { CellRef } from '../address/a1.js';
import type { RangeRef } from '../address/range.js';
import type { Node } from './ast.js';

/** Everything a formula refers to, as written. */
export interface FormulaReferences {
  readonly cells: readonly CellRef[];
  readonly ranges: readonly RangeRef[];
  /** Named ranges, as written. */
  readonly names: readonly string[];
  /** Function names, upper-cased, each once. */
  readonly functions: readonly string[];
}

/** Calls `visit` on the node and every node below it, parents first. */
export function walk(node: Node, visit: (node: Node) => void): void {
  const stack: Node[] = [node];
  while (stack.length > 0) {
    const current = stack.pop() as Node;
    visit(current);
    switch (current.type) {
      case 'call':
        for (let index = current.args.length - 1; index >= 0; index -= 1) {
          stack.push(current.args[index] as Node);
        }
        break;
      case 'unary':
      case 'percent':
        stack.push(current.operand);
        break;
      case 'binary':
        stack.push(current.right, current.left);
        break;
      default:
        break;
    }
  }
}

export function referencesOf(node: Node): FormulaReferences {
  const cells: CellRef[] = [];
  const ranges: RangeRef[] = [];
  const names: string[] = [];
  const functions = new Set<string>();
  walk(node, (current) => {
    if (current.type === 'cell') {
      cells.push(current.ref);
    } else if (current.type === 'range') {
      ranges.push(current.ref);
    } else if (current.type === 'name') {
      names.push(current.name);
    } else if (current.type === 'call') {
      functions.add(current.name);
    }
  });
  return { cells, ranges, names, functions: [...functions] };
}
