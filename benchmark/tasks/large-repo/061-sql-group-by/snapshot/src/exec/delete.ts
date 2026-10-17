import type { Catalog } from '../catalog/catalog.js';
import { evaluate } from '../eval/evaluator.js';
import { Scope } from '../eval/scope.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { DeleteStatement } from '../parser/ast.js';
import { validateExpr } from '../planner/validate.js';
import { truth } from '../values.js';
import type { Value } from '../values.js';

export function executeDelete(statement: DeleteStatement, catalog: Catalog, params: readonly Value[], functions: FunctionRegistry): number {
  const table = catalog.get(statement.table);
  const schema = table.schema;
  const scope = new Scope([{ name: schema.name, table: schema.name, columns: schema.columns.map((column) => column.name) }]);
  if (statement.where !== null) {
    validateExpr(statement.where, scope, functions);
  }
  const ids = new Set<number>();
  for (const row of table.rows) {
    const keep = statement.where === null || truth(evaluate(statement.where, { scope, frame: [row.values], params, functions })) === true;
    if (keep) {
      ids.add(row.id);
    }
  }
  return table.deleteAll(ids);
}
