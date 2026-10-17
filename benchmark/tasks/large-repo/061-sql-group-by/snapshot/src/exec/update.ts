import type { Catalog } from '../catalog/catalog.js';
import { evaluate } from '../eval/evaluator.js';
import { Scope } from '../eval/scope.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { UpdateStatement } from '../parser/ast.js';
import { validateExpr } from '../planner/validate.js';
import { columnIndex } from '../schema/schema.js';
import { truth } from '../values.js';
import type { Value } from '../values.js';

/** Updates the rows WHERE keeps; every new value is computed from the row as it was. All or nothing. */
export function executeUpdate(statement: UpdateStatement, catalog: Catalog, params: readonly Value[], functions: FunctionRegistry): number {
  const table = catalog.get(statement.table);
  const schema = table.schema;
  const scope = new Scope([{ name: schema.name, table: schema.name, columns: schema.columns.map((column) => column.name) }]);
  const assignments = statement.assignments.map((assignment) => {
    validateExpr(assignment.value, scope, functions);
    return { index: columnIndex(schema, assignment.column), value: assignment.value };
  });
  if (statement.where !== null) {
    validateExpr(statement.where, scope, functions);
  }
  const changes: { id: number; values: Value[] }[] = [];
  for (const row of table.rows) {
    const context = { scope, frame: [row.values], params, functions };
    if (statement.where !== null && truth(evaluate(statement.where, context)) !== true) {
      continue;
    }
    const values = [...row.values];
    for (const assignment of assignments) {
      values[assignment.index] = evaluate(assignment.value, context);
    }
    changes.push({ id: row.id, values });
  }
  return table.updateAll(changes);
}
