import { parseCellRef } from '../address/a1.js';
import { cellKey, compareKeys, parseKey } from '../address/key.js';
import { parseRangeRef } from '../address/range.js';
import type { RangeRef } from '../address/range.js';
import { DependencyGraph } from '../calc/graph.js';
import { callsAny, precedentKeys } from '../calc/precedents.js';
import { affectedBy, schedule } from '../calc/scheduler.js';
import { SystemClock } from '../clock.js';
import type { Clock } from '../clock.js';
import { SheetError } from '../errors.js';
import { evaluateFormula } from '../eval/evaluator.js';
import type { EvalContext } from '../eval/evaluator.js';
import { renameSheetIn, dropSheet } from '../formula/rewrite.js';
import type { Node } from '../formula/ast.js';
import { printFormula } from '../formula/printer.js';
import { referencesOf } from '../formula/references.js';
import { builtinFunctions } from '../functions/builtins.js';
import type { FunctionRegistry } from '../functions/registry.js';
import { SeededRandom } from '../random.js';
import { errorValue, sameValue } from '../values.js';
import type { CellValue } from '../values.js';
import { History } from './history.js';
import type { EditRecord } from './history.js';
import { parseInput } from './input.js';
import type { Input } from './input.js';
import { NameRegistry } from './names.js';
import { Sheet } from './sheet.js';
import type { Cell } from './sheet.js';

export interface WorkbookOptions {
  /** The sheets a new workbook starts with; `['Sheet1']` when not given. */
  sheets?: readonly string[];
  clock?: Clock;
  /** Seeds `RAND()`. */
  seed?: number;
  functions?: FunctionRegistry;
}

export interface CellChange {
  /** Sheet-qualified: `Sheet1!A1`. */
  readonly address: string;
  readonly before: CellValue;
  readonly after: CellValue;
}

export interface ChangeEvent {
  readonly cells: readonly CellChange[];
}

export type ChangeListener = (event: ChangeEvent) => void;

/** What the last recalculation did. */
export interface RecalcReport {
  /** The formula cells evaluated, sheet-qualified, in the order they were. */
  readonly evaluated: readonly string[];
  /** The cells found on a cycle, in workbook order: they became #CYCLE! without being evaluated. */
  readonly cycles: readonly string[];
}

/** A cell's place in the workbook. */
export interface Location {
  readonly sheet: string;
  readonly row: number;
  readonly col: number;
}

const SHEET_NAME = /^[^[\]:*?/\\!]{1,31}$/;

export class Workbook {
  readonly names = new NameRegistry();
  readonly functions: FunctionRegistry;
  readonly history = new History();
  /** Totals since the workbook was made: how many recalculations, and how many formula evaluations. */
  readonly stats = { recalculations: 0, evaluations: 0 };
  private readonly sheetList: Sheet[] = [];
  private readonly listeners = new Set<ChangeListener>();
  private readonly clock: Clock;
  private readonly random: SeededRandom;
  private readonly graph = new DependencyGraph();
  lastRecalc: RecalcReport = { evaluated: [], cycles: [] };
  private batchDepth = 0;
  private pendingEdits: { key: string; before: CellValue }[] = [];
  private pendingSeeds = new Set<string>();

  constructor(options: WorkbookOptions = {}) {
    this.clock = options.clock ?? new SystemClock();
    this.random = new SeededRandom(options.seed ?? 1);
    this.functions = options.functions ?? builtinFunctions();
    for (const name of options.sheets ?? ['Sheet1']) {
      this.checkSheetName(name);
      this.sheetList.push(new Sheet(name));
    }
    if (this.sheetList.length === 0) {
      throw new SheetError('invalid_operation', 'a workbook needs at least one sheet');
    }
    this.functions.onRegister((name) => this.usersChanged(this.graph.usersOfFunction(name)));
  }

  // ---- sheets

  sheetNames(): string[] {
    return this.sheetList.map((sheet) => sheet.name);
  }

  hasSheet(name: string): boolean {
    return this.sheetList.some((sheet) => sheet.name === name);
  }

  sheet(name: string): Sheet {
    const sheet = this.sheetList.find((candidate) => candidate.name === name);
    if (sheet === undefined) {
      throw new SheetError('unknown_sheet', `no sheet named ${name}`);
    }
    return sheet;
  }

  /** The sheet's position in the workbook, from 0; sheets that do not exist sort last. */
  sheetIndex(name: string): number {
    const index = this.sheetList.findIndex((sheet) => sheet.name === name);
    return index === -1 ? this.sheetList.length : index;
  }

  private checkSheetName(name: string): void {
    if (!SHEET_NAME.test(name) || name.startsWith("'") || name.endsWith("'")) {
      throw new SheetError('invalid_operation', `'${name}' cannot be a sheet name`);
    }
    if (this.sheetList.some((sheet) => sheet.name.toLowerCase() === name.toLowerCase())) {
      throw new SheetError('duplicate_sheet', `there is already a sheet named ${name}`);
    }
  }

  addSheet(name: string): Sheet {
    this.checkSheetName(name);
    const sheet = new Sheet(name);
    this.sheetList.push(sheet);
    // Formulas that read the new sheet's name were #REF! until now.
    this.recalculate();
    return sheet;
  }

  renameSheet(from: string, to: string): void {
    const sheet = this.sheet(from);
    if (from === to) {
      return;
    }
    if (from.toLowerCase() !== to.toLowerCase()) {
      this.checkSheetName(to);
    }
    this.rewriteFormulas((formula) => renameSheetIn(formula, from, to));
    this.names.renameSheet(from, to);
    sheet.name = to;
    this.history.clear();
    this.recalculate();
  }

  deleteSheet(name: string): void {
    const sheet = this.sheet(name);
    if (this.sheetList.length === 1) {
      throw new SheetError('invalid_operation', 'the last sheet cannot be deleted');
    }
    this.sheetList.splice(this.sheetList.indexOf(sheet), 1);
    this.rewriteFormulas((formula) => dropSheet(formula, name));
    this.names.dropSheet(name);
    this.history.clear();
    this.recalculate();
  }

  // ---- addresses

  /** `A1` (on the first sheet) or `Sheet2!B3` to a location; the sheet must exist. */
  locate(address: string): Location {
    const ref = parseCellRef(address);
    const sheet = ref.sheet ?? this.sheetList[0]?.name ?? '';
    this.sheet(sheet);
    return { sheet, row: ref.row, col: ref.col };
  }

  /** `A1:B2` (on the first sheet) or `Sheet2!A1:B2` to a sheet and a range. */
  locateRange(address: string): { sheet: string; range: RangeRef } {
    const range = parseRangeRef(address);
    const sheet = range.sheet ?? this.sheetList[0]?.name ?? '';
    this.sheet(sheet);
    return { sheet, range: { ...range, sheet: null } };
  }

  keyOf(location: Location): string {
    return cellKey(location.sheet, location.row, location.col);
  }

  /** Sorts sheet-qualified addresses into workbook order. */
  compareAddresses(a: string, b: string): number {
    return compareKeys(parseKey(a), parseKey(b), (sheet) => this.sheetIndex(sheet));
  }

  // ---- reading

  cellAt(location: Location): Cell | undefined {
    return this.sheet(location.sheet).get(location.row, location.col);
  }

  getValue(address: string): CellValue {
    return this.cellAt(this.locate(address))?.value ?? null;
  }

  getInput(address: string): string | null {
    return this.cellAt(this.locate(address))?.input ?? null;
  }

  /** The formula of a cell, with `=`; `null` when it holds none. */
  getFormula(address: string): string | null {
    const formula = this.cellAt(this.locate(address))?.formula ?? null;
    return formula === null ? null : `=${printFormula(formula)}`;
  }

  // ---- editing

  setCell(address: string, input: Input): void {
    this.setCells([[address, input]]);
  }

  /** Sets several cells as one edit: one recalculation, one undo step. */
  setCells(entries: readonly (readonly [string, Input])[] | Readonly<Record<string, Input>>): void {
    const list = Array.isArray(entries) ? entries : Object.entries(entries);
    this.edit(list.map(([address, input]) => ({ location: this.locate(address), input })));
  }

  /**
   * Writes inputs and records the edit for undo (unless replaying one), as one batch: what the edit reaches
   * is recalculated once. Every input is parsed first, so a formula that does not parse changes nothing.
   */
  edit(entries: readonly { location: Location; input: Input }[], record = true): void {
    const parsed = entries.map((entry) => ({ ...entry, parsed: parseInput(entry.input) }));
    this.batch(() => {
      const step: EditRecord[] = [];
      for (const { location, parsed: input } of parsed) {
        const before = this.cellAt(location);
        this.pendingEdits.push({ key: this.keyOf(location), before: before?.value ?? null });
        step.push({ ...location, before: before?.input ?? null, after: input.kind === 'empty' ? null : input.text });
        this.write(location, input);
      }
      if (record) {
        this.history.record(step);
      }
    });
  }

  /**
   * Puts a parsed input in a cell without recalculating, and records what it reads. A formula's value waits
   * for the recalculation.
   */
  write(location: Location, input: ReturnType<typeof parseInput>): void {
    const sheet = this.sheet(location.sheet);
    const key = this.keyOf(location);
    if (input.kind === 'empty') {
      sheet.delete(location.row, location.col);
      this.register(key, null);
      return;
    }
    if (input.kind === 'formula') {
      sheet.set(location.row, location.col, { input: `=${printFormula(input.formula)}`, formula: input.formula, value: null });
      this.register(key, input.formula);
      return;
    }
    sheet.set(location.row, location.col, { input: input.text, formula: null, value: input.value });
    this.register(key, null);
  }

  undo(): void {
    const step = this.history.takeUndo();
    if (step === undefined) {
      throw new SheetError('nothing_to_undo', 'there is nothing to undo');
    }
    this.edit(
      [...step].reverse().map((record) => ({ location: record, input: record.before })),
      false,
    );
  }

  redo(): void {
    const step = this.history.takeRedo();
    if (step === undefined) {
      throw new SheetError('nothing_to_redo', 'there is nothing to redo');
    }
    this.edit(
      step.map((record) => ({ location: record, input: record.after })),
      false,
    );
  }

  /** Every formula, rewritten; the inputs follow. Used by structural changes, which recalculate after. */
  rewriteFormulas(rewrite: (formula: Node, ownSheet: string) => Node): void {
    for (const sheet of this.sheetList) {
      for (const { cell } of sheet.formulas()) {
        const formula = rewrite(cell.formula as Node, sheet.name);
        cell.formula = formula;
        cell.input = `=${printFormula(formula)}`;
      }
    }
  }

  // ---- names

  /** Defines (or redefines) a named range: `defineName('Rates', 'Sheet2!A1:A12')`. */
  defineName(name: string, address: string): void {
    const { sheet, range } = this.locateRange(address);
    this.names.define(name, sheet, range);
    this.usersChanged(this.graph.usersOfName(name));
  }

  removeName(name: string): void {
    if (!this.names.remove(name)) {
      throw new SheetError('unknown_name', `no name ${name}`);
    }
    this.usersChanged(this.graph.usersOfName(name));
  }

  // ---- recalculation

  on(event: 'change', listener: ChangeListener): () => void {
    if (event !== 'change') {
      throw new SheetError('invalid_operation', `no event ${String(event)}`);
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: ChangeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  private context(sheet: string, read: (sheet: string, row: number, col: number) => CellValue): EvalContext {
    return {
      sheet,
      functions: this.functions,
      fn: { now: () => this.clock.now(), random: () => this.random.next() },
      hasSheet: (name) => this.hasSheet(name),
      cell: read,
      name: (name) => this.namedRange(name),
    };
  }

  /** A defined name's sheet and range; `null` when it is not defined or its sheet is gone. */
  namedRange(name: string): { sheet: string; range: RangeRef } | null {
    const named = this.names.get(name);
    return named === undefined || !this.hasSheet(named.sheet) ? null : { sheet: named.sheet, range: named.range };
  }

  /** The formula cells of the workbook, as keys, in workbook order. */
  private formulaKeys(): string[] {
    return this.sheetList.flatMap((sheet) => sheet.formulas().map(({ row, col }) => cellKey(sheet.name, row, col)));
  }

  private cellOfKey(key: string): Cell | undefined {
    const { sheet, row, col } = parseKey(key);
    return this.hasSheet(sheet) ? this.sheet(sheet).get(row, col) : undefined;
  }

  private isFormula(key: string): boolean {
    return (this.cellOfKey(key)?.formula ?? null) !== null;
  }

  // ---- the graph

  /** A cell's direct precedents, sheet-qualified, in workbook order. */
  precedents(address: string): string[] {
    return this.inWorkbookOrder(this.graph.precedents(this.keyOf(this.locate(address))));
  }

  /** The formula cells that read a cell directly, sheet-qualified, in workbook order. */
  dependents(address: string): string[] {
    return this.inWorkbookOrder(this.graph.dependents(this.keyOf(this.locate(address))));
  }

  private inWorkbookOrder(keys: Iterable<string>): string[] {
    const ranks = this.ranks(keys);
    return [...ranks.keys()].sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0));
  }

  /** Every key's place in workbook order. */
  private ranks(keys: Iterable<string>): Map<string, number> {
    const parts = [...new Set(keys)].map((key) => ({ key, ...parseKey(key) }));
    parts.sort((a, b) => compareKeys(a, b, (sheet) => this.sheetIndex(sheet)));
    return new Map(parts.map((part, index) => [part.key, index]));
  }

  /** Records what a cell's formula reads, or that it reads nothing. */
  private register(key: string, formula: Node | null): void {
    if (formula === null) {
      this.graph.remove(key);
      return;
    }
    const refs = referencesOf(formula);
    this.graph.set(key, {
      precedents: precedentKeys(formula, parseKey(key).sheet, { hasSheet: (name) => this.hasSheet(name), name: (name) => this.namedRange(name) }),
      names: refs.names,
      functions: refs.functions,
      volatile: callsAny(formula, (name) => this.functions.isVolatile(name)),
    });
  }

  private rebuildGraph(): void {
    this.graph.clear();
    for (const key of this.formulaKeys()) {
      this.register(key, this.cellOfKey(key)?.formula ?? null);
    }
  }

  /**
   * A name was defined, redefined or removed, or a function registered: what its users read (or whether they
   * are volatile) changes, so they are registered again and recalculated.
   */
  private usersChanged(users: readonly string[]): void {
    this.batch(() => {
      for (const key of users) {
        this.register(key, this.cellOfKey(key)?.formula ?? null);
        this.pendingSeeds.add(key);
      }
    });
  }

  // ---- recalculation

  /**
   * Runs `fn` with recalculation held back: every edit made inside is recalculated once, when the outermost
   * batch returns (also when it throws).
   */
  batch<T>(fn: () => T): T {
    this.batchDepth += 1;
    this.history.begin();
    try {
      return fn();
    } finally {
      this.history.end();
      this.batchDepth -= 1;
      if (this.batchDepth === 0) {
        this.flush();
      }
    }
  }

  /** Recalculates what the pending edits reach, plus the volatile cells and what reads them. */
  private flush(): void {
    const edits = this.pendingEdits;
    const seeds = this.pendingSeeds;
    this.pendingEdits = [];
    this.pendingSeeds = new Set();
    if (edits.length === 0 && seeds.size === 0) {
      return;
    }
    const start = [...edits.map((edit) => edit.key), ...seeds, ...this.graph.volatile()];
    const cells = affectedBy(start, (key) => this.graph.dependents(key), (key) => this.isFormula(key));
    this.run(cells, edits);
  }

  /**
   * Recalculates every formula in the workbook: the graph is rebuilt from the formulas as they are, and each
   * formula is evaluated once. Structural changes, new sheets and loading use it.
   */
  recalculate(): void {
    const edits = this.pendingEdits;
    this.pendingEdits = [];
    this.pendingSeeds = new Set();
    this.rebuildGraph();
    this.run(new Set(this.formulaKeys()), edits);
  }

  /** Evaluates `cells` in dependency order (cycle cells become #CYCLE!), then tells listeners what changed. */
  private run(cells: ReadonlySet<string>, edits: readonly { key: string; before: CellValue }[]): void {
    const previous = new Map<string, CellValue>();
    for (const key of cells) {
      previous.set(key, this.cellOfKey(key)?.value ?? null);
    }
    const ranks = this.ranks(cells);
    const plan = schedule(cells, (key) => this.graph.precedents(key), (key) => ranks.get(key) ?? 0);
    for (const key of plan.cycles) {
      const cell = this.cellOfKey(key);
      if (cell !== undefined) {
        cell.value = errorValue('#CYCLE!');
      }
    }
    const read = (sheet: string, row: number, col: number): CellValue => this.sheet(sheet).get(row, col)?.value ?? null;
    for (const key of plan.order) {
      const cell = this.cellOfKey(key);
      if (cell === undefined || cell.formula === null) {
        continue;
      }
      cell.value = evaluateFormula(cell.formula, this.context(parseKey(key).sheet, read));
      this.stats.evaluations += 1;
    }
    this.stats.recalculations += 1;
    this.lastRecalc = { evaluated: [...plan.order], cycles: [...plan.cycles] };

    const changes: CellChange[] = [];
    const listed = new Set<string>();
    for (const { key, before } of edits) {
      if (listed.has(key)) {
        continue;
      }
      listed.add(key);
      const after = this.cellOfKey(key)?.value ?? null;
      if (!sameValue(before, after)) {
        changes.push({ address: key, before, after });
      }
    }
    for (const key of [...plan.order, ...plan.cycles]) {
      if (listed.has(key)) {
        continue;
      }
      listed.add(key);
      const before = previous.get(key) ?? null;
      const after = this.cellOfKey(key)?.value ?? null;
      if (!sameValue(before, after)) {
        changes.push({ address: key, before, after });
      }
    }
    if (changes.length > 0) {
      this.emit({ cells: changes });
    }
  }
}
