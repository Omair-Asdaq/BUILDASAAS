# gridcalc

A spreadsheet engine.

## Cells

A workbook has one or more sheets; a cell is addressed `A1`, or `Sheet2!B3` on another sheet (quote a sheet
name with spaces: `'Q1 sales'!C4`). What is typed into a cell is its **input**: a number, `TRUE`/`FALSE`,
text, or a formula starting with `=`. An input starting with `'` is always text. A cell's **value** is its
input's value, or its formula's result.

## Formulas

Formulas use the usual operators (`+ - * / ^ & = <> < > <= >=` and postfix `%`), cell references
(`A1`, `$A$1`), ranges (`A1:B10`), named ranges and functions (`SUM`, `IF`, `VLOOKUP`, ... — see
`src/functions`). Errors are values: `#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?`, `#N/A`, `#NUM!`, and
`#CYCLE!` for a formula that reads itself through any chain of references. An error in an argument is the
result of most operations.

## Recalculation

Every change (an edit, a structural change, a new name) recalculates every formula in the workbook, each
reading the values the others have just been given. A cell on a cycle of references (`src/calc/cycles.ts`
finds them from what formulas reference, whether or not evaluation would follow the reference) is `#CYCLE!`
and is not evaluated. Listeners registered with `workbook.on('change', ...)` hear which values changed.

`NOW()` reads the workbook's clock and `RAND()` its seeded random generator, so tests can control both.
