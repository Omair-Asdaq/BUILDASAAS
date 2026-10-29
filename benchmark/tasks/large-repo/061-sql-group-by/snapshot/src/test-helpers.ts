import { Database } from './database.js';
import { SqlError } from './errors.js';

/** A shop: three customers (one without a region) and five orders (one without an amount). */
export function shop(): Database {
  const db = new Database();
  db.executeScript(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INTEGER NOT NULL, amount REAL, status TEXT DEFAULT 'open', placed TEXT);
    INSERT INTO customers VALUES (1, 'Ada', 'north'), (2, 'Brook', 'south'), (3, 'Cy', NULL);
    INSERT INTO orders (id, customer, amount, status, placed) VALUES
      (10, 1, 120.5, 'paid', '2026-01-03'),
      (11, 1, 80, 'open', '2026-01-20'),
      (12, 2, NULL, 'open', '2026-02-02'),
      (13, 2, 45.25, 'paid', '2026-02-11'),
      (14, 3, 300, 'refunded', '2026-02-28');
  `);
  return db;
}

/** The code of the SqlError `run` throws. */
export function refusal(run: () => unknown): string {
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
