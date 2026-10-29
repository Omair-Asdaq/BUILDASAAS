import type { ColumnType } from '../schema/types.js';
import type { Value } from '../values.js';

/** Where a node's text starts and ends in the statement. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

interface Node {
  readonly span: Span;
}

export interface LiteralExpr extends Node {
  readonly kind: 'literal';
  readonly value: Value;
}

export interface ParameterExpr extends Node {
  readonly kind: 'parameter';
  /** 0-based, in the order the `?` appear in the statement text. */
  readonly index: number;
}

export interface ColumnExpr extends Node {
  readonly kind: 'column';
  readonly table: string | null;
  readonly name: string;
}

export type UnaryOp = 'NEG' | 'POS' | 'NOT';

export interface UnaryExpr extends Node {
  readonly kind: 'unary';
  readonly op: UnaryOp;
  readonly operand: Expr;
}

export type BinaryOp = 'OR' | 'AND' | '=' | '<>' | '<' | '<=' | '>' | '>=' | '||' | '+' | '-' | '*' | '/' | '%';

export interface BinaryExpr extends Node {
  readonly kind: 'binary';
  readonly op: BinaryOp;
  readonly left: Expr;
  readonly right: Expr;
}

export interface IsNullExpr extends Node {
  readonly kind: 'is_null';
  readonly operand: Expr;
  readonly negated: boolean;
}

export interface BetweenExpr extends Node {
  readonly kind: 'between';
  readonly operand: Expr;
  readonly low: Expr;
  readonly high: Expr;
  readonly negated: boolean;
}

export interface InListExpr extends Node {
  readonly kind: 'in_list';
  readonly operand: Expr;
  readonly items: readonly Expr[];
  readonly negated: boolean;
}

export interface LikeExpr extends Node {
  readonly kind: 'like';
  readonly operand: Expr;
  readonly pattern: Expr;
  readonly negated: boolean;
}

export interface CaseExpr extends Node {
  readonly kind: 'case';
  readonly operand: Expr | null;
  readonly whens: readonly { readonly when: Expr; readonly then: Expr }[];
  readonly otherwise: Expr | null;
}

export interface CallExpr extends Node {
  readonly kind: 'call';
  /** Upper-cased. */
  readonly name: string;
  readonly args: readonly Expr[];
  /** `COUNT(DISTINCT x)`. */
  readonly distinct: boolean;
  /** `COUNT(*)`: no arguments. */
  readonly star: boolean;
}

export type Expr =
  | LiteralExpr
  | ParameterExpr
  | ColumnExpr
  | UnaryExpr
  | BinaryExpr
  | IsNullExpr
  | BetweenExpr
  | InListExpr
  | LikeExpr
  | CaseExpr
  | CallExpr;

export type SelectItem =
  | { readonly kind: 'star'; readonly table: string | null; readonly span: Span }
  | { readonly kind: 'expr'; readonly expr: Expr; readonly alias: string | null; readonly text: string; readonly span: Span };

export interface TableRef {
  readonly table: string;
  readonly alias: string | null;
  readonly span: Span;
}

export interface JoinClause {
  readonly kind: 'inner' | 'left';
  readonly table: TableRef;
  readonly on: Expr;
}

export interface OrderItem {
  readonly expr: Expr;
  readonly descending: boolean;
  readonly text: string;
}

export interface SelectStatement {
  readonly type: 'select';
  readonly distinct: boolean;
  readonly items: readonly SelectItem[];
  readonly from: TableRef | null;
  readonly joins: readonly JoinClause[];
  readonly where: Expr | null;
  readonly groupBy: readonly Expr[];
  readonly having: Expr | null;
  readonly orderBy: readonly OrderItem[];
  readonly limit: Expr | null;
  readonly offset: Expr | null;
  /** The statement's text, for naming columns and for `EXPLAIN`. */
  readonly text: string;
}

export interface InsertStatement {
  readonly type: 'insert';
  readonly table: string;
  readonly columns: readonly string[] | null;
  readonly rows: readonly (readonly Expr[])[];
}

export interface UpdateStatement {
  readonly type: 'update';
  readonly table: string;
  readonly assignments: readonly { readonly column: string; readonly value: Expr }[];
  readonly where: Expr | null;
}

export interface DeleteStatement {
  readonly type: 'delete';
  readonly table: string;
  readonly where: Expr | null;
}

export interface ColumnDefinition {
  readonly name: string;
  readonly type: ColumnType;
  readonly notNull: boolean;
  readonly primaryKey: boolean;
  readonly defaultValue: Expr | null;
}

export interface CreateTableStatement {
  readonly type: 'create_table';
  readonly table: string;
  readonly ifNotExists: boolean;
  readonly columns: readonly ColumnDefinition[];
}

export interface DropTableStatement {
  readonly type: 'drop_table';
  readonly table: string;
  readonly ifExists: boolean;
}

export interface ExplainStatement {
  readonly type: 'explain';
  readonly statement: SelectStatement;
}

export type Statement =
  | SelectStatement
  | InsertStatement
  | UpdateStatement
  | DeleteStatement
  | CreateTableStatement
  | DropTableStatement
  | ExplainStatement;

/** A statement and how many `?` parameters it takes. */
export interface ParsedStatement {
  readonly statement: Statement;
  readonly parameterCount: number;
  readonly text: string;
}
