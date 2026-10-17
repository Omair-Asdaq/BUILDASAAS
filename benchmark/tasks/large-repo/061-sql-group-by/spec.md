# The SQL engine cannot group or aggregate

`snapshot/` is `minisql`, a small in-memory SQL database: a lexer, a parser, a catalog, row storage with
constraints, an expression evaluator, a query planner, an executor, scalar functions, parameters and `EXPLAIN`.
It has its own suite (`npm test`), and its README describes the SQL it accepts and how values, `NULL` and
ordering behave.

Reports need totals per customer, per month, per status. Today `GROUP BY` and `HAVING` are refused as
unsupported, and `COUNT`, `SUM`, `AVG`, `MIN` and `MAX` are unknown functions. Add grouping and aggregation.

What must hold after your change:

1. **Grouping.** `SELECT … FROM … [WHERE …] GROUP BY e1, e2, …` returns one row per distinct combination of
   the grouping expressions' values, computed on the rows `WHERE` keeps. Grouping expressions may be columns
   or any expression. Two values are in the same group when the engine's `=` would call them equal, except
   that `NULL` keys form one group of their own.
2. **Aggregates.** `COUNT(*)` counts rows. `COUNT(x)` counts rows where `x` is not `NULL`, and
   `COUNT(DISTINCT x)` counts distinct non-`NULL` values. `SUM`, `AVG`, `MIN` and `MAX` ignore `NULL`s; over
   no non-`NULL` value, they return `NULL`. Aggregate names are case-insensitive, like every function's.
3. **Types.** `SUM` of integers is an integer; once any summed value is a real, the sum is a real. `AVG` is
   always a real. `MIN` and `MAX` compare as `ORDER BY` does.
4. **No `GROUP BY`.** A query whose select list or `HAVING` uses an aggregate, with no `GROUP BY`, treats all
   the rows `WHERE` keeps as one group and returns exactly one row, even when no row is kept (`COUNT(*)` is
   then `0` and `SUM` is `NULL`).
5. **`HAVING`** keeps the groups for which its condition is true. It may use aggregates, including ones that
   are not in the select list, and grouping expressions.
6. **What may be selected.** In a grouped query, the select list, `HAVING` and `ORDER BY` may only use
   aggregates, expressions identical to a grouping expression, columns that are grouping expressions, and
   expressions built from those. Anything else is refused with an `SqlError` coded `not_grouped`. An
   aggregate in `WHERE` or in `GROUP BY`, or an aggregate inside another aggregate, is refused as
   `misuse_of_aggregate`.
7. **Order and limits.** Without `ORDER BY`, groups come out in the order their first row came out of
   `WHERE`. `ORDER BY` may use an output column's alias, a grouping expression or an aggregate, ascending or
   descending, with the engine's usual ordering of `NULL`s. `DISTINCT`, `LIMIT` and `OFFSET` apply to the
   grouped rows, in that order, after `ORDER BY`.
8. **Column names.** An output column is named by its alias or, without one, by its select-list text exactly
   as written, as every other output column already is (`count(*)`, `SUM(amount)`).
9. **Parameters.** `?` parameters work inside aggregates, grouping expressions and `HAVING`, numbered in the
   order they appear in the statement text.
10. **`EXPLAIN`** shows an `Aggregate` step for a grouped query, between the filter and the projection,
    listing the grouping expressions' text (`Aggregate group=[customer, status]`, or `Aggregate group=[]`
    when there is no `GROUP BY`).

Every existing behaviour still holds: queries without aggregates run as before, and the existing suite
passes.
