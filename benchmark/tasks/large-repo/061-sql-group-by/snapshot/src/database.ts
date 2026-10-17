import { Catalog } from './catalog/catalog.js';
import { SqlError } from './errors.js';
import { executeDropTable, executeCreateTable } from './exec/ddl.js';
import { executeDelete } from './exec/delete.js';
import { executeInsert } from './exec/insert.js';
import { executeUpdate } from './exec/update.js';
import { executeQuery } from './executor/executor.js';
import { builtinFunctions } from './functions/builtins.js';
import type { FunctionRegistry, SqlFunction } from './functions/registry.js';
import { tokenize } from './lexer/lexer.js';
import { parse } from './parser/parser.js';
import type { ParsedStatement } from './parser/ast.js';
import { explainPlan } from './planner/explain.js';
import { planSelect } from './planner/planner.js';
import { resultSet } from './results/result-set.js';
import { CatalogSnapshot } from './storage/snapshot.js';
import type { ResultSet } from './results/result-set.js';
import { real } from './values.js';
import type { SqlValue, Value } from './values.js';

export type ExecuteResult =
  | { readonly kind: 'rows'; readonly result: ResultSet }
  | { readonly kind: 'changes'; readonly changes: number }
  | { readonly kind: 'schema'; readonly changed: boolean }
  | { readonly kind: 'plan'; readonly lines: readonly string[] };

/** Caller values as the engine holds them: a number with a fraction is a real. */
function bind(params: readonly SqlValue[]): Value[] {
  return params.map((value) => (typeof value === 'number' && !Number.isInteger(value) ? real(value) : value));
}

/** One in-memory database. */
export class Database {
  readonly catalog = new Catalog();
  readonly functions: FunctionRegistry = builtinFunctions();

  /** Adds a scalar function, or replaces one with the same name. */
  createFunction(fn: SqlFunction): void {
    this.functions.register(fn);
  }

  private prepare(sql: string, params: readonly SqlValue[]): { parsed: ParsedStatement; values: Value[] } {
    const parsed = parse(sql);
    if (parsed.parameterCount !== params.length) {
      throw new SqlError('wrong_parameter_count', `the statement takes ${parsed.parameterCount} parameter(s), ${params.length} given`);
    }
    return { parsed, values: bind(params) };
  }

  execute(sql: string, params: readonly SqlValue[] = []): ExecuteResult {
    const { parsed, values } = this.prepare(sql, params);
    const statement = parsed.statement;
    switch (statement.type) {
      case 'select': {
        const plan = planSelect(statement, this.catalog, this.functions, parsed.text);
        const output = executeQuery(plan, this.catalog, values, this.functions);
        return { kind: 'rows', result: resultSet(output.columns, [...output.rows]) };
      }
      case 'explain':
        return { kind: 'plan', lines: explainPlan(planSelect(statement.statement, this.catalog, this.functions, parsed.text)) };
      case 'insert':
        return { kind: 'changes', changes: executeInsert(statement, this.catalog, values, this.functions) };
      case 'update':
        return { kind: 'changes', changes: executeUpdate(statement, this.catalog, values, this.functions) };
      case 'delete':
        return { kind: 'changes', changes: executeDelete(statement, this.catalog, values, this.functions) };
      case 'create_table':
        return { kind: 'schema', changed: executeCreateTable(statement, this.catalog, this.functions) };
      case 'drop_table':
        return { kind: 'schema', changed: executeDropTable(statement, this.catalog) };
    }
  }

  /** A SELECT's rows; any other statement is refused. */
  query(sql: string, params: readonly SqlValue[] = []): ResultSet {
    const result = this.execute(sql, params);
    if (result.kind !== 'rows') {
      throw new SqlError('unsupported', 'query() runs SELECT statements; use run() or execute()');
    }
    return result.result;
  }

  /** How many rows an INSERT, UPDATE or DELETE changed. */
  run(sql: string, params: readonly SqlValue[] = []): number {
    const result = this.execute(sql, params);
    return result.kind === 'changes' ? result.changes : 0;
  }

  explain(sql: string, params: readonly SqlValue[] = []): string[] {
    const result = this.execute(sql.trim().toUpperCase().startsWith('EXPLAIN') ? sql : `EXPLAIN ${sql}`, params);
    return result.kind === 'plan' ? [...result.lines] : [];
  }

  /**
   * Runs `work`; if it throws, every table's rows are put back as they were before it started, and the error
   * is thrown on. Tables created or dropped inside are not undone.
   */
  transaction<T>(work: (db: Database) => T): T {
    const snapshot = new CatalogSnapshot(this.catalog);
    try {
      return work(this);
    } catch (error) {
      snapshot.restore();
      throw error;
    }
  }

  /** Runs every statement of a script, separated by `;` outside strings and comments. */
  executeScript(script: string): ExecuteResult[] {
    const tokens = tokenize(script);
    const results: ExecuteResult[] = [];
    let start = 0;
    for (const token of tokens) {
      if ((token.kind === 'punctuation' && token.value === ';') || token.kind === 'eof') {
        const text = script.slice(start, token.start);
        if (text.trim() !== '' && tokenize(text).length > 1) {
          results.push(this.execute(text));
        }
        start = token.end;
      }
    }
    return results;
  }
}
