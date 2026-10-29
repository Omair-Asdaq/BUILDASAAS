import type { Catalog } from '../catalog/catalog.js';
import { SqlError } from '../errors.js';
import { evaluate } from '../eval/evaluator.js';
import type { EvalContext } from '../eval/evaluator.js';
import { readColumn } from '../eval/scope.js';
import type { Frame } from '../eval/scope.js';
import { accumulator } from '../functions/aggregates.js';
import type { Accumulator } from '../functions/aggregates.js';
import type { FunctionRegistry } from '../functions/registry.js';
import type { Expr } from '../parser/ast.js';
import type { PlanStep, QueryPlan } from '../planner/plan.js';
import { numeric, plain, truth, valueKey } from '../values.js';
import type { Value } from '../values.js';
import { distinctRows } from './distinct.js';
import { nestedLoopJoin } from './join.js';
import { sortByKeys } from './sort.js';

/** A row on its way through the pipeline: its source rows, then (after the projection) its output. */
export interface WorkingRow {
  readonly frame: Frame;
  output: Value[];
  keys: Value[];
  /** After the aggregate step: each aggregate's value for the row's group. */
  aggregates?: ReadonlyMap<Expr, Value>;
}

export interface QueryOutput {
  readonly columns: readonly string[];
  readonly rows: readonly Value[][];
}

interface RunContext {
  readonly plan: QueryPlan;
  readonly catalog: Catalog;
  readonly params: readonly Value[];
  readonly functions: FunctionRegistry;
}

function contextFor(run: RunContext, frame: Frame, aggregates?: ReadonlyMap<Expr, Value>): EvalContext {
  return { scope: run.plan.scope, frame, params: run.params, functions: run.functions, ...(aggregates === undefined ? {} : { aggregates }) };
}

function count(expr: Expr | null, run: RunContext, what: string): number | null {
  if (expr === null) {
    return null;
  }
  const value = numeric(evaluate(expr, contextFor(run, [])));
  if (value === null || !Number.isInteger(value) || value < 0) {
    throw new SqlError('invalid_limit', `${what} must be a whole number, zero or more`);
  }
  return value;
}

function runStep(step: PlanStep, rows: WorkingRow[], run: RunContext): WorkingRow[] {
  switch (step.kind) {
    case 'scan': {
      const source = run.plan.sources[step.source];
      const table = run.catalog.get(source?.table ?? '');
      return table.rows.map((row) => ({ frame: [row.values], output: [], keys: [] }));
    }
    case 'join': {
      const source = run.plan.sources[step.source];
      const table = run.catalog.get(source?.table ?? '');
      const frames = nestedLoopJoin(
        rows.map((row) => row.frame),
        table.rows.map((row) => row.values),
        step.join,
        (frame) => truth(evaluate(step.on, contextFor(run, frame))) === true,
      );
      return frames.map((frame) => ({ frame, output: [], keys: [] }));
    }
    case 'filter':
      return rows.filter((row) => truth(evaluate(step.condition, contextFor(run, row.frame))) === true);
    case 'aggregate': {
      // One group per distinct key, in the order each key first comes out of WHERE; NULL keys are one group.
      const groups = new Map<string, { frame: Frame; accumulators: Accumulator[] }>();
      for (const row of rows) {
        const context = contextFor(run, row.frame);
        const key = step.groupBy.map((expr) => valueKey(evaluate(expr, context))).join('\u0000');
        let group = groups.get(key);
        if (group === undefined) {
          group = { frame: row.frame, accumulators: step.aggregates.map(accumulator) };
          groups.set(key, group);
        }
        step.aggregates.forEach((call, index) => {
          const value = call.star || call.args[0] === undefined ? null : evaluate(call.args[0], context);
          group?.accumulators[index]?.add(value);
        });
      }
      // Without GROUP BY every kept row is one group, and there is one even when no row was kept.
      if (groups.size === 0 && step.groupBy.length === 0) {
        groups.set('', { frame: run.plan.sources.map(() => null), accumulators: step.aggregates.map(accumulator) });
      }
      return [...groups.values()].map((group) => ({
        frame: group.frame,
        output: [],
        keys: [],
        aggregates: new Map<Expr, Value>(step.aggregates.map((call, index) => [call, group.accumulators[index]?.result() ?? null])),
      }));
    }
    case 'having':
      return rows.filter((row) => truth(evaluate(step.condition, contextFor(run, row.frame, row.aggregates))) === true);
    case 'project':
      for (const row of rows) {
        row.output = step.columns.map((column) =>
          column.kind === 'column' ? readColumn(row.frame, column.binding) : evaluate(column.expr, contextFor(run, row.frame, row.aggregates)),
        );
      }
      return rows;
    case 'sort': {
      for (const row of rows) {
        row.keys = step.keys.map((key) =>
          key.source.kind === 'output'
            ? (row.output[key.source.index] ?? null)
            : evaluate(key.source.expr, contextFor(run, row.frame, row.aggregates)),
        );
      }
      return sortByKeys(rows, (row) => row.keys, step.keys.map((key) => key.descending));
    }
    case 'distinct':
      return distinctRows(rows, (row) => row.output);
    case 'limit': {
      const limit = count(step.limit, run, 'LIMIT');
      const offset = count(step.offset, run, 'OFFSET') ?? 0;
      return rows.slice(offset, limit === null ? undefined : offset + limit);
    }
  }
}

/** Runs a planned query. A query with no FROM runs once, on one empty frame. */
export function executeQuery(plan: QueryPlan, catalog: Catalog, params: readonly Value[], functions: FunctionRegistry): QueryOutput {
  const run: RunContext = { plan, catalog, params, functions };
  let rows: WorkingRow[] = plan.sources.length === 0 ? [{ frame: [], output: [], keys: [] }] : [];
  for (const step of plan.steps) {
    rows = runStep(step, rows, run);
  }
  return { columns: plan.columns, rows: rows.map((row) => row.output) };
}

export function plainRows(output: QueryOutput): ReturnType<typeof plain>[][] {
  return output.rows.map((row) => row.map(plain));
}
