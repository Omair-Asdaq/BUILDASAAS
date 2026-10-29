import { describe, expect, it } from 'vitest';

import { dumpSchema } from './catalog/introspection.js';
import { tokenize } from './lexer/lexer.js';
import { parse } from './parser/parser.js';
import { importCsv, toCsv } from './results/csv.js';
import { column } from './results/result-set.js';
import { SqlError } from './errors.js';
import { refusal, shop } from './test-helpers.js';
import { compareValues } from './values.js';

describe('writing', () => {
  it('fills defaults and refuses NULL and duplicate keys, all rows or none', () => {
    const db = shop();
    expect(refusal(() => db.run("INSERT INTO customers (id, name) VALUES (5, 'Eve'), (6, NULL)"))).toBe('not_null_violation');
    expect(refusal(() => db.run("INSERT INTO customers VALUES (1, 'Dup', NULL)"))).toBe('primary_key_violation');
    expect(column(db.query('SELECT id FROM customers'))).toEqual([1, 2, 3]);
    db.run('INSERT INTO orders (id, customer) VALUES (15, 1)');
    expect(db.query('SELECT amount, status FROM orders WHERE id = 15').rows).toEqual([[null, 'open']]);
  });

  it('computes every new value of an UPDATE from the row as it was', () => {
    const db = shop();
    expect(db.run("UPDATE orders SET amount = amount * 2, status = 'paid' WHERE status = 'open'")).toBe(2);
    expect(db.query('SELECT id, amount, status FROM orders WHERE id IN (11, 12) ORDER BY id').rows).toEqual([
      [11, 160, 'paid'],
      [12, null, 'paid'],
    ]);
  });

  it('lets an UPDATE swap primary keys, checking the keys only at the end', () => {
    const db = shop();
    db.run('UPDATE customers SET id = 4 - id WHERE id IN (1, 3)');
    expect(db.query('SELECT id, name FROM customers ORDER BY id').rows).toEqual([
      [1, 'Cy'],
      [2, 'Brook'],
      [3, 'Ada'],
    ]);
  });

  it('deletes the rows WHERE keeps', () => {
    const db = shop();
    expect(db.run('DELETE FROM orders WHERE amount IS NULL')).toBe(1);
    expect(column(db.query('SELECT id FROM orders'))).toEqual([10, 11, 13, 14]);
  });

  it('puts every row back when a transaction fails', () => {
    const db = shop();
    expect(
      refusal(() =>
        db.transaction(() => {
          db.run("INSERT INTO customers VALUES (7, 'Gil', NULL)");
          db.run("INSERT INTO customers VALUES (1, 'Dup', NULL)");
        }),
      ),
    ).toBe('primary_key_violation');
    expect(column(db.query('SELECT id FROM customers'))).toEqual([1, 2, 3]);
    db.run("INSERT INTO customers VALUES (7, 'Gil', NULL)");
    expect(column(db.query('SELECT id FROM customers WHERE id = 7'))).toEqual([7]);
  });
});

describe('text in and out', () => {
  it('tokenizes strings, quoted names, numbers, parameters and comments', () => {
    const tokens = tokenize('SELECT \'it\'\'s\', "Name", 1.5, ? -- note\n FROM t');
    expect(tokens.map((token) => [token.kind, token.value])).toEqual([
      ['keyword', 'SELECT'],
      ['string', "it's"],
      ['punctuation', ','],
      ['quoted_identifier', 'Name'],
      ['punctuation', ','],
      ['real', '1.5'],
      ['punctuation', ','],
      ['parameter', '?'],
      ['keyword', 'FROM'],
      ['identifier', 't'],
      ['eof', ''],
    ]);
  });

  it('reports where a syntax error is', () => {
    let error: unknown;
    try {
      parse('SELECT FROM orders');
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SqlError);
    expect((error as SqlError).code).toBe('syntax_error');
    expect((error as SqlError).position).toBe(7);
  });

  it('writes results as CSV that loads back', () => {
    const db = shop();
    const csv = toCsv(db.query('SELECT id, name, region FROM customers ORDER BY id'));
    expect(csv).toBe('id,name,region\n1,Ada,north\n2,Brook,south\n3,Cy,');
    db.run('CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, region TEXT)');
    expect(importCsv(db, 'people', csv)).toBe(3);
    expect(db.query('SELECT * FROM people WHERE region IS NULL').rows).toEqual([[3, 'Cy', null]]);
  });

  it('dumps the schema as CREATE TABLE statements', () => {
    expect(dumpSchema(shop().catalog)).toEqual([
      'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT)',
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INTEGER NOT NULL, amount REAL, status TEXT DEFAULT 'open', placed TEXT)",
    ]);
  });

  it('orders values across types: NULL, numbers, texts by code point, booleans', () => {
    expect([true, 'b', 2, null, 'B', 1.5, false].sort(compareValues)).toEqual([null, 1.5, 2, 'B', 'b', false, true]);
  });

  it('runs a script, ignoring semicolons inside strings and comments', () => {
    const db = shop();
    const results = db.executeScript("INSERT INTO customers VALUES (8, 'semi;colon', NULL); -- done; really\nSELECT name FROM customers WHERE id = 8;");
    expect(results.at(-1)).toEqual({ kind: 'rows', result: { columns: ['name'], rows: [['semi;colon']] } });
  });
});
