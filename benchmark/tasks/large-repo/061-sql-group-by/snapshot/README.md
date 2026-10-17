# minisql

An in-memory SQL database for tests and tools. Not fast; exact.

## Statements

`CREATE TABLE`, `DROP TABLE`, `INSERT INTO … VALUES …`, `UPDATE … SET … [WHERE …]`, `DELETE FROM … [WHERE …]`,
`SELECT [DISTINCT] … FROM t [AS a] [[LEFT] JOIN u [AS b] ON …] [WHERE …] [ORDER BY …] [LIMIT n [OFFSET m]]`,
and `EXPLAIN SELECT …`. Keywords and function names are case-insensitive; identifiers are case-insensitive
unless double-quoted. Parameters are written `?` and bound in the order they appear in the statement text.

## Values

A value is an integer, a real, a text, a boolean or `NULL`. Integers and reals compare and add as numbers;
`1 = 1.0` is true. Integer division truncates toward zero; division by zero is refused (`division_by_zero`).
Any arithmetic or comparison with `NULL` is `NULL`, and `WHERE` keeps a row only when its condition is true.
`AND`, `OR` and `NOT` use three-valued logic.

## Ordering

`ORDER BY` sorts `NULL` first when ascending and last when descending. Across types the order is numbers,
then texts, then booleans. Texts compare by code point. Rows that compare equal keep the order they arrived
in.

## Output columns

An output column is named by its alias, or else by its text in the select list exactly as written
(`SELECT upper(name)` gives a column named `upper(name)`). `SELECT *` gives each table's columns in order.
