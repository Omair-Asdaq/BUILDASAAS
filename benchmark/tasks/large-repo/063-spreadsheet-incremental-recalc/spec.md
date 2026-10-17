# Every edit recalculates the whole workbook

`snapshot/` is `gridcalc`, a spreadsheet engine: A1 addresses and ranges, a formula parser and printer, a
function library, sheets, named ranges, structural edits (rows, sheets), undo and redo, paste, CSV and JSON.
It has its own suite (`npm test`), and its README describes how a workbook is recalculated.

Today every change recalculates every formula in the workbook. On a sheet of ten thousand formulas, typing
one number evaluates ten thousand formulas, and a long chain of formulas overflows the stack. Recalculation
must evaluate only what a change affects.

The words used below: a cell's **precedents** are the cells its formula reads: every cell of every range it
names (empty cells included), the cells of the named ranges it uses, on whichever sheet they are. Its
**dependents** are the cells whose formulas read it. **Workbook order** sorts cells by their sheet's position
in the workbook, then row, then column.

What must hold after your change:

1. **The graph.** `workbook.precedents(address)` and `workbook.dependents(address)` return a cell's direct
   precedents and direct dependents as sheet-qualified addresses (`'Sheet1!B2'`), in workbook order, with no
   repeats. A cell with no formula has no precedents. Both follow every change below.
2. **What a recalculation evaluates.** After a change, the formulas evaluated are exactly those of the
   changed cells (when they hold formulas) and of every cell that depends on a changed cell, directly or
   through other cells, plus every **volatile** cell (one whose formula calls a function registered as
   volatile: `NOW`, `TODAY`, `RAND`, `RANDBETWEEN`) and the cells that depend on those. Each is evaluated once. `workbook.lastRecalc.evaluated` lists them, as
   sheet-qualified addresses, in the order they were evaluated.
3. **Order.** A formula is evaluated only after every precedent it has among the cells being evaluated.
   Among the cells ready to evaluate, the first in workbook order goes first.
4. **Cycles.** A cell on a cycle of references (a formula reading itself counts) gets `#CYCLE!` without being
   evaluated, and is not in `evaluated`; `workbook.lastRecalc.cycles` lists the cycle cells found in that
   recalculation in workbook order. A cell that depends on a cycle cell is evaluated as usual, reading
   `#CYCLE!` from it. Changing a formula so the cycle is broken recalculates its cells normally.
5. **Long chains.** A chain of 10,000 formulas, each reading the one before it, recalculates without
   overflowing the stack, after the first cell changes and after a full recalculation.
6. **Batches.** `workbook.batch(fn)` runs `fn`, and every edit made inside it is recalculated once, when `fn`
   returns: one recalculation, each affected formula evaluated once, one change event, and one undo step
   (`undo()` reverts every edit of the batch). `setCells` is a batch.
7. **Change events.** Each recalculation emits at most one `change` event, whose `cells` lists every cell
   whose value changed, as `{ address, before, after }`: first the edited cells, in the order they were
   first edited, then the formula cells, in the order they were evaluated, then the cells that became
   `#CYCLE!`, in workbook order. Each cell appears once. No event when no value changed.
8. **Names and functions.** Defining, redefining or removing a named range recalculates exactly the cells
   whose formulas use the name, and their dependents. A formula that uses a name that does not exist yet
   depends on it, and is recalculated when the name is defined. Likewise, registering a function with
   `workbook.functions.register(fn)` recalculates exactly the cells whose formulas call it (until then
   `#NAME?`) and their dependents; when the function is volatile, those cells are volatile from then on.
9. **Full recalculations.** Inserting or deleting rows, adding, renaming or deleting a sheet, loading a
   workbook from JSON, and `recalculate()` evaluate every formula in the workbook once, in the order of
   requirement 3, and rebuild the graph: afterwards the graph (requirement 1) and later edits (requirement
   2) follow the cells where they now are.
10. **Every edit.** Undo, redo, paste and CSV import recalculate incrementally, each as one batch.

Values do not change: every formula has the value it has today, cycles included (`RAND()` aside, whose
values follow the order of evaluation), and the existing suite passes.
