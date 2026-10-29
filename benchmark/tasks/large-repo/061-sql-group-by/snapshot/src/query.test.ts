import { describe, expect, it } from 'vitest';

import { column } from './results/result-set.js';
import { refusal, shop } from './test-helpers.js';

describe('selecting', () => {
  it('returns every column of every row, in insertion order', () => {
    const result = shop().query('SELECT * FROM customers');
    expect(result.columns).toEqual(['id', 'name', 'region']);
    expect(result.rows).toEqual([
      [1, 'Ada', 'north'],
      [2, 'Brook', 'south'],
      [3, 'Cy', null],
    ]);
  });

  it('keeps a row only when WHERE is true, never when it is NULL', () => {
    const db = shop();
    expect(column(db.query('SELECT id FROM orders WHERE amount > 50'))).toEqual([10, 11, 14]);
    expect(column(db.query('SELECT id FROM orders WHERE NOT (amount > 50)'))).toEqual([13]);
  });

  it('sorts NULL first ascending and last descending, keeping ties in order', () => {
    const db = shop();
    expect(column(db.query('SELECT id FROM orders ORDER BY amount'))).toEqual([12, 13, 11, 10, 14]);
    expect(column(db.query('SELECT id FROM orders ORDER BY amount DESC'))).toEqual([14, 10, 11, 13, 12]);
    expect(column(db.query('SELECT id FROM orders ORDER BY status'))).toEqual([11, 12, 10, 13, 14]);
  });

  it('orders by an output alias or position', () => {
    const db = shop();
    const byAlias = db.query('SELECT id, amount * 2 AS doubled FROM orders WHERE amount IS NOT NULL ORDER BY doubled DESC');
    expect(column(byAlias)).toEqual([14, 10, 11, 13]);
    const byPosition = db.query('SELECT id, amount * 2 AS doubled FROM orders WHERE amount IS NOT NULL ORDER BY 2');
    expect(column(byPosition)).toEqual([13, 11, 10, 14]);
  });

  it('limits and offsets after ordering, and refuses a negative limit', () => {
    const db = shop();
    expect(column(db.query('SELECT id FROM orders ORDER BY id LIMIT 2 OFFSET 1'))).toEqual([11, 12]);
    expect(refusal(() => db.query('SELECT id FROM orders LIMIT -1'))).toBe('invalid_limit');
  });

  it('removes duplicate rows with DISTINCT', () => {
    expect(column(shop().query('SELECT DISTINCT status FROM orders ORDER BY status'))).toEqual(['open', 'paid', 'refunded']);
  });

  it('names columns by alias or by their text as written', () => {
    const result = shop().query('SELECT upper(name), name AS who, 1+1 FROM customers WHERE id = 1');
    expect(result.columns).toEqual(['upper(name)', 'who', '1+1']);
    expect(result.rows).toEqual([['ADA', 'Ada', 2]]);
  });

  it('runs a SELECT without FROM once', () => {
    expect(shop().query("SELECT 1 + 2, 'x' || 'y'").rows).toEqual([[3, 'xy']]);
  });
});

describe('joins', () => {
  it('joins inner and left, a missing right side reading as NULL', () => {
    const db = shop();
    db.run("INSERT INTO customers VALUES (4, 'Dee', 'east')");
    expect(db.query("SELECT c.name, o.id FROM customers c JOIN orders o ON o.customer = c.id WHERE o.status = 'paid' ORDER BY o.id").rows).toEqual([
      ['Ada', 10],
      ['Brook', 13],
    ]);
    expect(db.query("SELECT c.name, o.id FROM customers c LEFT JOIN orders o ON o.customer = c.id AND o.status = 'paid' ORDER BY c.id").rows).toEqual([
      ['Ada', 10],
      ['Brook', 13],
      ['Cy', null],
      ['Dee', null],
    ]);
  });

  it('refuses a bare column name that two tables share', () => {
    expect(refusal(() => shop().query('SELECT id FROM customers c JOIN orders o ON o.customer = c.id'))).toBe('ambiguous_column');
  });
});

describe('expressions', () => {
  it('types arithmetic: integer division truncates, a real makes a real', () => {
    const db = shop();
    expect(db.query('SELECT 7 / 2, 7.0 / 2, 7 % 3, -2 * 3').rows).toEqual([[3, 3.5, 1, -6]]);
    expect(db.query('SELECT TYPEOF(7 / 2), TYPEOF(4.0 / 2), TYPEOF(NULL)').rows).toEqual([['integer', 'real', 'null']]);
    expect(refusal(() => db.query('SELECT 1 / 0'))).toBe('division_by_zero');
  });

  it('refuses to compare a text with a number', () => {
    expect(refusal(() => shop().query('SELECT id FROM customers WHERE name > 3'))).toBe('type_error');
  });

  it('matches LIKE patterns ignoring ASCII case', () => {
    expect(column(shop().query("SELECT name FROM customers WHERE name LIKE 'a%' OR name LIKE '_y'"))).toEqual(['Ada', 'Cy']);
  });

  it('evaluates CASE in order', () => {
    const rows = shop().query(
      "SELECT id, CASE WHEN amount IS NULL THEN 'unknown' WHEN amount >= 100 THEN 'large' ELSE 'small' END AS size FROM orders ORDER BY id",
    ).rows;
    expect(rows.map((row) => row[1])).toEqual(['large', 'small', 'unknown', 'small', 'large']);
  });

  it('gives IN three-valued answers', () => {
    const db = shop();
    expect(column(db.query('SELECT id FROM orders WHERE customer IN (1, 3) ORDER BY id'))).toEqual([10, 11, 14]);
    expect(db.query('SELECT 2 IN (1, NULL), 1 IN (1, NULL), 2 NOT IN (1, NULL)').rows).toEqual([[null, true, null]]);
  });

  it('binds parameters in the order they appear', () => {
    const db = shop();
    expect(column(db.query('SELECT id FROM orders WHERE customer = ? AND amount > ? ORDER BY id', [1, 100]))).toEqual([10]);
    expect(refusal(() => db.query('SELECT id FROM orders WHERE customer = ?', []))).toBe('wrong_parameter_count');
  });

  it('calls the built-in functions', () => {
    expect(
      shop().query("SELECT SUBSTR('minisql', 2, 3), COALESCE(NULL, 'x'), ROUND(2.345, 2), YEAR_MONTH('2026-02-11'), LENGTH('héllo')").rows,
    ).toEqual([['ini', 'x', 2.35, '2026-02', 5]]);
  });
});

describe('checks before any row is read', () => {
  it('refuses unknown tables, columns and functions, and wrong argument counts, even on an empty table', () => {
    const db = shop();
    db.run('CREATE TABLE empty (x INTEGER)');
    expect(refusal(() => db.query('SELECT nope FROM empty'))).toBe('unknown_column');
    expect(refusal(() => db.query('SELECT * FROM missing'))).toBe('unknown_table');
    expect(refusal(() => db.query('SELECT frobnicate(x) FROM empty'))).toBe('unknown_function');
    expect(refusal(() => db.query('SELECT upper(x, x) FROM empty'))).toBe('wrong_arguments');
  });

  it('explains the pipeline in the order it runs', () => {
    expect(
      shop().explain('SELECT c.name, o.amount FROM customers c LEFT JOIN orders o ON o.customer = c.id WHERE o.amount > 10 ORDER BY o.amount DESC LIMIT 3'),
    ).toEqual([
      'Scan customers AS c',
      'Join LEFT orders AS o ON o.customer = c.id',
      'Filter o.amount > 10',
      'Project c.name, o.amount',
      'Sort o.amount DESC',
      'Limit 3',
    ]);
  });
});
