import { formatCellRef } from '../address/a1.js';
import { formatRangeRef } from '../address/range.js';
import { PERCENT_PRECEDENCE, PRECEDENCE, UNARY_PRECEDENCE } from './ast.js';
import type { Node } from './ast.js';

function precedenceOf(node: Node): number {
  switch (node.type) {
    case 'binary':
      return PRECEDENCE[node.op];
    case 'percent':
      return PERCENT_PRECEDENCE;
    case 'unary':
      return UNARY_PRECEDENCE;
    default:
      return 100;
  }
}

function wrap(node: Node, needed: number): string {
  const text = printFormula(node);
  return precedenceOf(node) < needed ? `(${text})` : text;
}

/** A formula's text, without `=`, with the fewest brackets that keep its meaning. */
export function printFormula(node: Node): string {
  switch (node.type) {
    case 'number':
      return String(node.value);
    case 'string':
      return `"${node.value.replace(/"/g, '""')}"`;
    case 'boolean':
      return node.value ? 'TRUE' : 'FALSE';
    case 'error':
      return node.code;
    case 'cell':
      return formatCellRef(node.ref);
    case 'range':
      return formatRangeRef(node.ref);
    case 'name':
      return node.name;
    case 'call':
      return `${node.name}(${node.args.map(printFormula).join(', ')})`;
    case 'unary':
      return `${node.op}${wrap(node.operand, UNARY_PRECEDENCE + 1)}`;
    case 'percent':
      return `${wrap(node.operand, PERCENT_PRECEDENCE)}%`;
    case 'binary': {
      const precedence = PRECEDENCE[node.op];
      return `${wrap(node.left, precedence)}${node.op}${wrap(node.right, precedence + 1)}`;
    }
  }
}
