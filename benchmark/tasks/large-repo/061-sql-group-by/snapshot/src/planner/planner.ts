import type { Catalog } from '../catalog/catalog.js';
import { SqlError } from '../errors.js';
import { Scope } from '../eval/scope.js';
import type { Source } from '../eval/scope.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { SelectStatement, TableRef } from '../parser/ast.js';
import { sameName } from '../schema/schema.js';
import type { OutputColumn, PlanStep, QueryPlan, SortKey } from './plan.js';
import { validateExpr } from './validate.js';

function sourceOf(catalog: Catalog, ref: TableRef): Source {
  const table = catalog.get(ref.table);
  return {
    name: ref.alias ?? table.schema.name,
    table: table.schema.name,
    columns: table.schema.columns.map((column) => column.name),
  };
}

/**
 * Turns a parsed SELECT into the pipeline the executor runs: scan and joins, filter, projection, sort,
 * distinct, limit. Every name and function is checked here, before a row is read.
 */
export function planSelect(statement: SelectStatement, catalog: Catalog, functions: FunctionRegistry, text: string): QueryPlan {
  const refs = statement.from === null ? [] : [statement.from, ...statement.joins.map((join) => join.table)];
  const sources = refs.map((ref) => sourceOf(catalog, ref));
  const scope = new Scope(sources);
  const steps: PlanStep[] = [];
  const slice = (start: number, end: number): string => text.slice(start, end);

  if (statement.from !== null) {
    steps.push({ kind: 'scan', source: 0 });
  }
  statement.joins.forEach((join, index) => {
    validateExpr(join.on, new Scope(sources.slice(0, index + 2)), functions);
    steps.push({ kind: 'join', source: index + 1, join: join.kind, on: join.on, text: slice(join.on.span.start, join.on.span.end) });
  });
  if (statement.where !== null) {
    validateExpr(statement.where, scope, functions);
    steps.push({ kind: 'filter', condition: statement.where, text: slice(statement.where.span.start, statement.where.span.end) });
  }

  const columns: OutputColumn[] = [];
  /** Each output column's alias, `null` when it has none: what a bare name in ORDER BY may refer to. */
  const aliases: (string | null)[] = [];
  for (const item of statement.items) {
    if (item.kind === 'star') {
      const wanted = item.table === null ? sources.map((_, index) => index) : [sources.findIndex((source) => sameName(source.name, item.table as string))];
      if (wanted.length === 0 || wanted[0] === -1) {
        throw new SqlError(item.table === null ? 'syntax_error' : 'unknown_table', item.table === null ? 'SELECT * needs a FROM clause' : `no table named ${item.table} in this query`);
      }
      for (const sourceIndex of wanted) {
        const source = sources[sourceIndex] as Source;
        source.columns.forEach((name, column) => {
          columns.push({ kind: 'column', name, binding: { source: sourceIndex, column } });
          aliases.push(null);
        });
      }
      continue;
    }
    validateExpr(item.expr, scope, functions);
    columns.push({ kind: 'expr', name: item.alias ?? item.text, expr: item.expr });
    aliases.push(item.alias);
  }
  steps.push({ kind: 'project', columns });

  if (statement.orderBy.length > 0) {
    const keys: SortKey[] = statement.orderBy.map((item) => {
      const expr = item.expr;
      // A bare name that is an output column's alias means that column, even where a table column has the
      // same name.
      if (expr.kind === 'column' && expr.table === null) {
        const index = aliases.findIndex((alias) => alias !== null && sameName(alias, expr.name));
        if (index !== -1) {
          return { source: { kind: 'output', index }, descending: item.descending, text: item.text };
        }
      }
      if (expr.kind === 'literal' && typeof expr.value === 'number' && Number.isInteger(expr.value)) {
        if (expr.value < 1 || expr.value > columns.length) {
          throw new SqlError('unknown_column', `ORDER BY position ${expr.value} is not between 1 and ${columns.length}`);
        }
        return { source: { kind: 'output', index: expr.value - 1 }, descending: item.descending, text: item.text };
      }
      validateExpr(expr, scope, functions);
      return { source: { kind: 'expr', expr }, descending: item.descending, text: item.text };
    });
    steps.push({ kind: 'sort', keys });
  }
  if (statement.distinct) {
    steps.push({ kind: 'distinct' });
  }
  if (statement.limit !== null) {
    const end = statement.offset?.span.end ?? statement.limit.span.end;
    steps.push({ kind: 'limit', limit: statement.limit, offset: statement.offset, text: slice(statement.limit.span.start, end) });
  }
  return { scope, sources, steps, columns: columns.map((column) => column.name) };
}
