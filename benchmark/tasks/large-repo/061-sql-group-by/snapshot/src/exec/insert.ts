import type { Catalog } from '../catalog/catalog.js';
import { SqlError } from '../errors.js';
import { evaluate } from '../eval/evaluator.js';
import { Scope } from '../eval/scope.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { InsertStatement } from '../parser/ast.js';
import { columnIndex } from '../schema/schema.js';
import type { Value } from '../values.js';

/** Inserts every row of the statement, or none. Columns left out take their default (or `NULL`). */
export function executeInsert(statement: InsertStatement, catalog: Catalog, params: readonly Value[], functions: FunctionRegistry): number {
  const table = catalog.get(statement.table);
  const schema = table.schema;
  const targets = statement.columns === null ? schema.columns.map((_, index) => index) : statement.columns.map((name) => columnIndex(schema, name));
  if (new Set(targets).size !== targets.length) {
    throw new SqlError('duplicate_column', 'a column is named twice in the INSERT');
  }
  const context = { scope: new Scope([]), frame: [], params, functions };
  const rows = statement.rows.map((exprs) => {
    if (exprs.length !== targets.length) {
      throw new SqlError('syntax_error', `${targets.length} column(s) but ${exprs.length} value(s)`);
    }
    const values: Value[] = schema.columns.map((column) => column.defaultValue);
    exprs.forEach((expr, index) => {
      values[targets[index] as number] = evaluate(expr, context);
    });
    return values;
  });
  return table.insertAll(rows);
}
