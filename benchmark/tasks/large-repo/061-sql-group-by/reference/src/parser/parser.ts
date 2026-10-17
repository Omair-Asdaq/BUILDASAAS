import { SqlError } from '../errors.js';
import { tokenize } from '../lexer/lexer.js';
import { parseColumnType } from '../schema/types.js';
import type {
  ColumnDefinition,
  CreateTableStatement,
  DeleteStatement,
  DropTableStatement,
  Expr,
  InsertStatement,
  JoinClause,
  OrderItem,
  ParsedStatement,
  SelectItem,
  SelectStatement,
  Statement,
  TableRef,
  UpdateStatement,
} from './ast.js';
import { TokenCursor } from './cursor.js';
import { parseExpression } from './expressions.js';

/** Parses one statement, optionally followed by `;`. */
export function parse(text: string): ParsedStatement {
  const c = new TokenCursor(text, tokenize(text));
  const statement = parseStatement(c);
  c.acceptPunctuation(';');
  if (!c.atEnd()) {
    throw c.error('expected the end of the statement');
  }
  return { statement, parameterCount: c.parameters, text };
}

function parseStatement(c: TokenCursor): Statement {
  const token = c.peek();
  if (token.kind !== 'keyword') {
    throw c.error('expected a statement');
  }
  switch (token.value) {
    case 'SELECT':
      return parseSelect(c);
    case 'INSERT':
      return parseInsert(c);
    case 'UPDATE':
      return parseUpdate(c);
    case 'DELETE':
      return parseDelete(c);
    case 'CREATE':
      return parseCreate(c);
    case 'DROP':
      return parseDrop(c);
    case 'EXPLAIN': {
      c.next();
      if (!c.atKeyword('SELECT')) {
        throw new SqlError('unsupported', 'only SELECT can be explained', c.peek().start);
      }
      return { type: 'explain', statement: parseSelect(c) };
    }
    default:
      throw c.error('expected a statement');
  }
}

function parseSelectItem(c: TokenCursor): SelectItem {
  const start = c.peek().start;
  if (c.atOperator('*')) {
    c.next();
    return { kind: 'star', table: null, span: { start, end: c.lastEnd } };
  }
  if (c.atIdentifier() && c.peek(1).kind === 'punctuation' && c.peek(1).value === '.' && c.peek(2).kind === 'operator' && c.peek(2).value === '*') {
    const table = c.expectIdentifier('a table name');
    c.next();
    c.next();
    return { kind: 'star', table, span: { start, end: c.lastEnd } };
  }
  const expr = parseExpression(c);
  const text = c.text.slice(start, c.lastEnd);
  let alias: string | null = null;
  if (c.acceptKeyword('AS')) {
    alias = c.expectIdentifier('an alias');
  } else if (c.atIdentifier()) {
    alias = c.expectIdentifier('an alias');
  }
  return { kind: 'expr', expr, alias, text, span: { start, end: c.lastEnd } };
}

function parseTableRef(c: TokenCursor): TableRef {
  const start = c.peek().start;
  const table = c.expectIdentifier('a table name');
  let alias: string | null = null;
  if (c.acceptKeyword('AS')) {
    alias = c.expectIdentifier('an alias');
  } else if (c.atIdentifier()) {
    alias = c.expectIdentifier('an alias');
  }
  return { table, alias, span: { start, end: c.lastEnd } };
}

function parseJoins(c: TokenCursor): JoinClause[] {
  const joins: JoinClause[] = [];
  for (;;) {
    let kind: JoinClause['kind'] | null = null;
    if (c.atKeyword('LEFT')) {
      c.next();
      c.acceptKeyword('OUTER');
      c.expectKeyword('JOIN');
      kind = 'left';
    } else if (c.atKeyword('INNER')) {
      c.next();
      c.expectKeyword('JOIN');
      kind = 'inner';
    } else if (c.acceptKeyword('JOIN')) {
      kind = 'inner';
    }
    if (kind === null) {
      return joins;
    }
    const table = parseTableRef(c);
    c.expectKeyword('ON');
    joins.push({ kind, table, on: parseExpression(c) });
  }
}

function parseOrderBy(c: TokenCursor): OrderItem[] {
  const items: OrderItem[] = [];
  do {
    const start = c.peek().start;
    const expr = parseExpression(c);
    const text = c.text.slice(start, c.lastEnd);
    let descending = false;
    if (c.acceptKeyword('DESC')) {
      descending = true;
    } else {
      c.acceptKeyword('ASC');
    }
    items.push({ expr, descending, text });
  } while (c.acceptPunctuation(','));
  return items;
}

export function parseSelect(c: TokenCursor): SelectStatement {
  const start = c.expectKeyword('SELECT').start;
  const distinct = c.acceptKeyword('DISTINCT');
  const items: SelectItem[] = [parseSelectItem(c)];
  while (c.acceptPunctuation(',')) {
    items.push(parseSelectItem(c));
  }
  let from: TableRef | null = null;
  let joins: JoinClause[] = [];
  if (c.acceptKeyword('FROM')) {
    from = parseTableRef(c);
    joins = parseJoins(c);
  }
  const where = c.acceptKeyword('WHERE') ? parseExpression(c) : null;
  const groupBy: Expr[] = [];
  if (c.acceptKeyword('GROUP')) {
    c.expectKeyword('BY');
    groupBy.push(parseExpression(c));
    while (c.acceptPunctuation(',')) {
      groupBy.push(parseExpression(c));
    }
  }
  const having = c.acceptKeyword('HAVING') ? parseExpression(c) : null;
  let orderBy: OrderItem[] = [];
  if (c.acceptKeyword('ORDER')) {
    c.expectKeyword('BY');
    orderBy = parseOrderBy(c);
  }
  let limit: Expr | null = null;
  let offset: Expr | null = null;
  if (c.acceptKeyword('LIMIT')) {
    limit = parseExpression(c);
    if (c.acceptKeyword('OFFSET')) {
      offset = parseExpression(c);
    }
  }
  return {
    type: 'select',
    distinct,
    items,
    from,
    joins,
    where,
    groupBy,
    having,
    orderBy,
    limit,
    offset,
    text: c.text.slice(start, c.lastEnd),
  };
}

function parseInsert(c: TokenCursor): InsertStatement {
  c.expectKeyword('INSERT');
  c.expectKeyword('INTO');
  const table = c.expectIdentifier('a table name');
  let columns: string[] | null = null;
  if (c.acceptPunctuation('(')) {
    columns = [c.expectIdentifier('a column name')];
    while (c.acceptPunctuation(',')) {
      columns.push(c.expectIdentifier('a column name'));
    }
    c.expectPunctuation(')');
  }
  c.expectKeyword('VALUES');
  const rows: Expr[][] = [];
  do {
    c.expectPunctuation('(');
    const row: Expr[] = [parseExpression(c)];
    while (c.acceptPunctuation(',')) {
      row.push(parseExpression(c));
    }
    c.expectPunctuation(')');
    rows.push(row);
  } while (c.acceptPunctuation(','));
  return { type: 'insert', table, columns, rows };
}

function parseUpdate(c: TokenCursor): UpdateStatement {
  c.expectKeyword('UPDATE');
  const table = c.expectIdentifier('a table name');
  c.expectKeyword('SET');
  const assignments: { column: string; value: Expr }[] = [];
  do {
    const column = c.expectIdentifier('a column name');
    if (!c.atOperator('=')) {
      throw c.error("expected '='");
    }
    c.next();
    assignments.push({ column, value: parseExpression(c) });
  } while (c.acceptPunctuation(','));
  const where = c.acceptKeyword('WHERE') ? parseExpression(c) : null;
  return { type: 'update', table, assignments, where };
}

function parseDelete(c: TokenCursor): DeleteStatement {
  c.expectKeyword('DELETE');
  c.expectKeyword('FROM');
  const table = c.expectIdentifier('a table name');
  const where = c.acceptKeyword('WHERE') ? parseExpression(c) : null;
  return { type: 'delete', table, where };
}

function parseColumnDefinition(c: TokenCursor): ColumnDefinition {
  const name = c.expectIdentifier('a column name');
  const typeName = c.expectIdentifier('a column type');
  if (c.acceptPunctuation('(')) {
    const size = c.next();
    if (size.kind !== 'integer') {
      throw c.error('expected a size', size);
    }
    c.expectPunctuation(')');
  }
  let notNull = false;
  let primaryKey = false;
  let defaultValue: Expr | null = null;
  for (;;) {
    if (c.atKeyword('NOT')) {
      c.next();
      c.expectKeyword('NULL');
      notNull = true;
    } else if (c.acceptKeyword('PRIMARY')) {
      c.expectKeyword('KEY');
      primaryKey = true;
    } else if (c.acceptKeyword('DEFAULT')) {
      defaultValue = parseExpression(c);
    } else {
      break;
    }
  }
  return { name, type: parseColumnType(typeName), notNull: notNull || primaryKey, primaryKey, defaultValue };
}

function parseCreate(c: TokenCursor): CreateTableStatement {
  c.expectKeyword('CREATE');
  c.expectKeyword('TABLE');
  let ifNotExists = false;
  if (c.acceptKeyword('IF')) {
    c.expectKeyword('NOT');
    c.expectKeyword('EXISTS');
    ifNotExists = true;
  }
  const table = c.expectIdentifier('a table name');
  c.expectPunctuation('(');
  const columns: ColumnDefinition[] = [parseColumnDefinition(c)];
  while (c.acceptPunctuation(',')) {
    columns.push(parseColumnDefinition(c));
  }
  c.expectPunctuation(')');
  return { type: 'create_table', table, ifNotExists, columns };
}

function parseDrop(c: TokenCursor): DropTableStatement {
  c.expectKeyword('DROP');
  c.expectKeyword('TABLE');
  let ifExists = false;
  if (c.acceptKeyword('IF')) {
    c.expectKeyword('EXISTS');
    ifExists = true;
  }
  return { type: 'drop_table', table: c.expectIdentifier('a table name'), ifExists };
}
