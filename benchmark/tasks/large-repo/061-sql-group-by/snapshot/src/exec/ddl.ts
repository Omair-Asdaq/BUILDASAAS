import type { Catalog } from '../catalog/catalog.js';
import { SqlError } from '../errors.js';
import { evaluate } from '../eval/evaluator.js';
import { Scope } from '../eval/scope.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { CreateTableStatement, DropTableStatement } from '../parser/ast.js';
import { makeSchema } from '../schema/schema.js';
import { coerce } from '../schema/types.js';

export function executeCreateTable(statement: CreateTableStatement, catalog: Catalog, functions: FunctionRegistry): boolean {
  const context = { scope: new Scope([]), frame: [], params: [], functions };
  const columns = statement.columns.map((definition) => {
    let defaultValue = null;
    if (definition.defaultValue !== null) {
      if (definition.defaultValue.kind === 'parameter') {
        throw new SqlError('unsupported', 'a default value cannot be a parameter');
      }
      defaultValue = coerce(evaluate(definition.defaultValue, context), definition.type, definition.name);
    }
    return {
      name: definition.name,
      type: definition.type,
      notNull: definition.notNull,
      primaryKey: definition.primaryKey,
      defaultValue,
    };
  });
  return catalog.create(makeSchema(statement.table, columns), statement.ifNotExists);
}

export function executeDropTable(statement: DropTableStatement, catalog: Catalog): boolean {
  return catalog.drop(statement.table, statement.ifExists);
}
