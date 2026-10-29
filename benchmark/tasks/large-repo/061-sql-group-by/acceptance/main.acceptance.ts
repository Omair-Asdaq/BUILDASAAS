// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { Database } from '../snapshot/src/database.js';
import { SqlError } from '../snapshot/src/errors.js';

function shop(): Database {
  const db = new Database();
  db.executeScript(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INTEGER NOT NULL, amount REAL, status TEXT DEFAULT 'open', placed TEXT);
    CREATE TABLE t (g TEXT, v INTEGER);
    INSERT INTO customers VALUES (1, 'Ada', 'north'), (2, 'Brook', 'south'), (3, 'Cy', NULL), (4, 'Dee', NULL);
    INSERT INTO orders (id, customer, amount, status, placed) VALUES
      (10, 1, 120.5, 'paid', '2026-01-03'),
      (11, 1, 80, 'open', '2026-01-20'),
      (12, 2, NULL, 'open', '2026-02-02'),
      (13, 2, 45.25, 'paid', '2026-02-11'),
      (14, 3, 300, 'refunded', '2026-02-28');
    INSERT INTO t VALUES ('a', NULL), ('a', NULL), ('b', 1), ('b', 2), ('c', 2), ('c', 4);
  `);
  return db;
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SqlError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an SqlError');
}

const rows = (db: Database, sql: string, params: (string | number | boolean | null)[] = []): unknown[][] => db.query(sql, params).rows;

describe('grouping and aggregates', () => {
  it('returns one row per group, in the order groups first appear', () => {
    const db = shop();
    const result = db.query('SELECT customer, COUNT(*), SUM(amount) FROM orders GROUP BY customer');
    expect(result.columns).toEqual(['customer', 'COUNT(*)', 'SUM(amount)']);
    expect(result.rows).toEqual([
      [1, 2, 200.5],
      [2, 2, 45.25],
      [3, 1, 300],
    ]);
  });

  it('counts rows, non-NULL values and distinct values', () => {
    expect(rows(shop(), 'SELECT COUNT(*), COUNT(amount), COUNT(DISTINCT status), count(distinct customer) FROM orders')).toEqual([[5, 4, 3, 3]]);
  });

  it('skips NULL in SUM, AVG, MIN and MAX, and gives NULL over no value', () => {
    expect(rows(shop(), 'SELECT g, SUM(v), AVG(v), MIN(v), MAX(v), COUNT(v) FROM t GROUP BY g')).toEqual([
      ['a', null, null, null, null, 0],
      ['b', 3, 1.5, 1, 2, 2],
      ['c', 6, 3, 2, 4, 2],
    ]);
  });

  it('types the results: an integer sum stays an integer, AVG is always a real', () => {
    const db = shop();
    expect(rows(db, "SELECT TYPEOF(SUM(v)), TYPEOF(AVG(v)), TYPEOF(SUM(v * 1.0)) FROM t WHERE g = 'c'")).toEqual([['integer', 'real', 'real']]);
    expect(rows(db, "SELECT TYPEOF(MIN(placed)), MIN(placed), MAX(amount) FROM orders")).toEqual([['text', '2026-01-03', 300]]);
  });

  it('returns exactly one row without GROUP BY, even when no row is kept', () => {
    const db = shop();
    expect(rows(db, 'SELECT COUNT(*), SUM(amount), MAX(placed) FROM orders WHERE amount > 1000')).toEqual([[0, null, null]]);
    expect(rows(db, 'SELECT COUNT(*) FROM orders')).toEqual([[5]]);
  });

  it('groups by an expression, and puts NULL keys in one group of their own', () => {
    const db = shop();
    expect(rows(db, 'SELECT YEAR_MONTH(placed) AS month, SUM(amount) FROM orders GROUP BY YEAR_MONTH(placed) ORDER BY month')).toEqual([
      ['2026-01', 200.5],
      ['2026-02', 345.25],
    ]);
    expect(rows(db, 'SELECT region, COUNT(*) FROM customers GROUP BY region ORDER BY region')).toEqual([
      [null, 2],
      ['north', 1],
      ['south', 1],
    ]);
    expect(rows(db, 'SELECT COUNT(*) FROM orders GROUP BY CASE WHEN id < 12 THEN 1 ELSE 1.0 END')).toEqual([[5]]);
  });
});

describe('HAVING', () => {
  it('keeps the groups whose condition is true, using aggregates outside the select list', () => {
    expect(rows(shop(), 'SELECT customer FROM orders GROUP BY customer HAVING SUM(amount) > 100 ORDER BY customer')).toEqual([[1], [3]]);
  });

  it('may test a grouping expression, and works without GROUP BY', () => {
    const db = shop();
    expect(rows(db, "SELECT status, COUNT(*) FROM orders GROUP BY status HAVING status <> 'open'")).toEqual([
      ['paid', 2],
      ['refunded', 1],
    ]);
    expect(rows(db, 'SELECT COUNT(*) FROM orders HAVING COUNT(*) > 10')).toEqual([]);
  });
});

describe('what a grouped query may use', () => {
  it('refuses a column that is neither grouped nor aggregated, wherever it is', () => {
    const db = shop();
    expect(refusal(() => db.query('SELECT customer, amount FROM orders GROUP BY customer'))).toBe('not_grouped');
    expect(refusal(() => db.query('SELECT customer FROM orders GROUP BY customer ORDER BY amount'))).toBe('not_grouped');
    expect(refusal(() => db.query('SELECT customer FROM orders GROUP BY customer HAVING amount > 1'))).toBe('not_grouped');
    expect(refusal(() => db.query('SELECT name, COUNT(*) FROM customers'))).toBe('not_grouped');
  });

  it('accepts expressions built from grouped columns, identical grouping expressions and qualified names', () => {
    const db = shop();
    expect(rows(db, 'SELECT customer * 10, COUNT(*) FROM orders GROUP BY customer')).toEqual([
      [10, 2],
      [20, 2],
      [30, 1],
    ]);
    expect(rows(db, 'SELECT UPPER(status), COUNT(*) FROM orders GROUP BY upper( status )')).toEqual([
      ['PAID', 2],
      ['OPEN', 2],
      ['REFUNDED', 1],
    ]);
    expect(rows(db, 'SELECT o.customer, COUNT(*) FROM orders o GROUP BY customer ORDER BY o.customer DESC')).toEqual([
      [3, 1],
      [2, 2],
      [1, 2],
    ]);
  });

  it('refuses an aggregate in WHERE, in GROUP BY, or inside another aggregate', () => {
    const db = shop();
    expect(refusal(() => db.query('SELECT customer FROM orders WHERE SUM(amount) > 1 GROUP BY customer'))).toBe('misuse_of_aggregate');
    expect(refusal(() => db.query('SELECT COUNT(*) FROM orders GROUP BY COUNT(*)'))).toBe('misuse_of_aggregate');
    expect(refusal(() => db.query('SELECT SUM(COUNT(*)) FROM orders'))).toBe('misuse_of_aggregate');
  });
});

describe('order, limits, names and parameters', () => {
  it('orders by an alias, an aggregate or several keys', () => {
    const db = shop();
    expect(rows(db, 'SELECT customer, SUM(amount) AS total FROM orders GROUP BY customer ORDER BY total DESC').map((row) => row[0])).toEqual([3, 1, 2]);
    expect(rows(db, 'SELECT customer FROM orders GROUP BY customer ORDER BY SUM(amount)')).toEqual([[2], [1], [3]]);
    expect(rows(db, 'SELECT customer FROM orders GROUP BY customer ORDER BY COUNT(*) DESC, customer DESC')).toEqual([[2], [1], [3]]);
  });

  it('applies DISTINCT, LIMIT and OFFSET to the grouped rows after ORDER BY', () => {
    const db = shop();
    expect(rows(db, 'SELECT DISTINCT COUNT(*) FROM orders GROUP BY customer ORDER BY 1')).toEqual([[1], [2]]);
    expect(rows(db, 'SELECT customer FROM orders GROUP BY customer ORDER BY customer LIMIT 1 OFFSET 1')).toEqual([[2]]);
  });

  it('names columns by alias or by their text exactly as written', () => {
    expect(shop().query('SELECT count(*), Sum(amount) AS s, max(placed) FROM orders').columns).toEqual(['count(*)', 's', 'max(placed)']);
  });

  it('binds parameters inside aggregates, WHERE and HAVING in text order', () => {
    expect(
      rows(shop(), 'SELECT customer, SUM(amount * ?) FROM orders WHERE status = ? GROUP BY customer HAVING SUM(amount) > ? ORDER BY customer', [2, 'paid', 50]),
    ).toEqual([[1, 241]]);
  });

  it('aggregates over a LEFT JOIN, a missing side counting as NULL', () => {
    expect(
      rows(shop(), 'SELECT c.name, COUNT(o.id), SUM(o.amount) FROM customers c LEFT JOIN orders o ON o.customer = c.id GROUP BY c.name ORDER BY c.name'),
    ).toEqual([
      ['Ada', 2, 200.5],
      ['Brook', 2, 45.25],
      ['Cy', 1, 300],
      ['Dee', 0, null],
    ]);
  });
});

describe('EXPLAIN and everything else', () => {
  it('shows the Aggregate step between the filter and the projection', () => {
    const db = shop();
    expect(db.explain('SELECT customer, COUNT(*) FROM orders WHERE amount > 0 GROUP BY customer, status ORDER BY customer')).toEqual([
      'Scan orders',
      'Filter amount > 0',
      'Aggregate group=[customer, status]',
      'Project customer, COUNT(*)',
      'Sort customer',
    ]);
    expect(db.explain('SELECT COUNT(*) FROM orders')).toEqual(['Scan orders', 'Aggregate group=[]', 'Project COUNT(*)']);
  });

  it('runs queries without aggregates as before', () => {
    const db = shop();
    expect(rows(db, 'SELECT id FROM orders WHERE amount > 50 ORDER BY id')).toEqual([[10], [11], [14]]);
    expect(refusal(() => db.query('SELECT frobnicate(1)'))).toBe('unknown_function');
    expect(db.explain('SELECT id FROM orders ORDER BY id')).toEqual(['Scan orders', 'Project id', 'Sort id']);
  });
});
