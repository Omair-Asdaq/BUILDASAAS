import type { ColumnBinding, Scope, Source } from '../eval/scope.js';
import type { CallExpr, Expr } from '../parser/ast.js';

/** One output column: a resolved `*` column, or an expression. */
export type OutputColumn =
  | { readonly kind: 'column'; readonly name: string; readonly binding: ColumnBinding }
  | { readonly kind: 'expr'; readonly name: string; readonly expr: Expr };

/** What one `ORDER BY` item sorts on: an output column, or an expression over the input row. */
export type SortSource = { readonly kind: 'output'; readonly index: number } | { readonly kind: 'expr'; readonly expr: Expr };

export interface SortKey {
  readonly source: SortSource;
  readonly descending: boolean;
  readonly text: string;
}

/** A query is a pipeline of steps, run in this order; each optional step appears at most once. */
export type PlanStep =
  | { readonly kind: 'scan'; readonly source: number }
  | { readonly kind: 'join'; readonly source: number; readonly join: 'inner' | 'left'; readonly on: Expr; readonly text: string }
  | { readonly kind: 'filter'; readonly condition: Expr; readonly text: string }
  | {
      readonly kind: 'aggregate';
      readonly groupBy: readonly Expr[];
      /** Every aggregate the later steps read, each computed once per group. */
      readonly aggregates: readonly CallExpr[];
      readonly texts: readonly string[];
    }
  | { readonly kind: 'having'; readonly condition: Expr; readonly text: string }
  | { readonly kind: 'project'; readonly columns: readonly OutputColumn[] }
  | { readonly kind: 'sort'; readonly keys: readonly SortKey[] }
  | { readonly kind: 'distinct' }
  | { readonly kind: 'limit'; readonly limit: Expr | null; readonly offset: Expr | null; readonly text: string };

export interface QueryPlan {
  readonly scope: Scope;
  readonly sources: readonly Source[];
  readonly steps: readonly PlanStep[];
  readonly columns: readonly string[];
}
