import { SheetError } from '../errors.js';
import { errorValue, isError, toNumber } from '../values.js';
import type { CellValue, ErrorValue } from '../values.js';

/** A range argument: its values, row by row. */
export interface RangeArg {
  readonly kind: 'range';
  readonly rows: readonly (readonly CellValue[])[];
}

export type Arg = CellValue | RangeArg;

export function isRangeArg(arg: Arg): arg is RangeArg {
  return typeof arg === 'object' && arg !== null && (arg as { kind?: unknown }).kind === 'range';
}

/** What a function may read besides its arguments. */
export interface FunctionContext {
  now(): Date;
  random(): number;
}

interface FunctionBase {
  readonly name: string;
  readonly minArgs: number;
  readonly maxArgs: number;
  /** A volatile function's result can change with nothing it reads changing (the time, a random number). */
  readonly volatile?: boolean;
}

export interface EagerFunction extends FunctionBase {
  readonly lazy?: false;
  call(args: readonly Arg[], context: FunctionContext): CellValue;
}

/** A function that decides which arguments to evaluate (`IF`, `IFERROR`). */
export interface LazyFunction extends FunctionBase {
  readonly lazy: true;
  call(args: readonly (() => Arg)[], context: FunctionContext): CellValue;
}

export type SpreadsheetFunction = EagerFunction | LazyFunction;

export class FunctionRegistry {
  private readonly functions = new Map<string, SpreadsheetFunction>();
  private readonly listeners = new Set<(name: string) => void>();

  register(fn: SpreadsheetFunction): void {
    const name = fn.name.toUpperCase();
    if (this.functions.has(name)) {
      throw new SheetError('invalid_operation', `function ${name} is already registered`);
    }
    this.functions.set(name, fn);
    for (const listener of this.listeners) {
      listener(name);
    }
  }

  /** Calls `listener` with a function's upper-cased name each time one is registered; returns how to stop. */
  onRegister(listener: (name: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get(name: string): SpreadsheetFunction | undefined {
    return this.functions.get(name.toUpperCase());
  }

  has(name: string): boolean {
    return this.functions.has(name.toUpperCase());
  }

  isVolatile(name: string): boolean {
    return this.get(name)?.volatile === true;
  }

  names(): string[] {
    return [...this.functions.keys()].sort();
  }
}

/** Every value of every argument, ranges flattened row by row. */
export function flatten(args: readonly Arg[]): CellValue[] {
  const out: CellValue[] = [];
  for (const arg of args) {
    if (isRangeArg(arg)) {
      for (const row of arg.rows) {
        out.push(...row);
      }
    } else {
      out.push(arg);
    }
  }
  return out;
}

/** One value from an argument: a one-cell range is its cell; a larger range is `#VALUE!`. */
export function scalar(arg: Arg): CellValue {
  if (!isRangeArg(arg)) {
    return arg;
  }
  if (arg.rows.length === 1 && arg.rows[0]?.length === 1) {
    return arg.rows[0][0] ?? null;
  }
  return errorValue('#VALUE!');
}

/**
 * The numbers of the arguments, as `SUM` and friends read them: inside ranges only numbers count (text,
 * booleans and empty cells are passed over); an argument given directly is converted. Any error is returned.
 */
export function numbersOf(args: readonly Arg[]): number[] | ErrorValue {
  const out: number[] = [];
  for (const arg of args) {
    if (isRangeArg(arg)) {
      for (const row of arg.rows) {
        for (const value of row) {
          if (isError(value)) {
            return value;
          }
          if (typeof value === 'number') {
            out.push(value);
          }
        }
      }
      continue;
    }
    if (arg === null) {
      continue;
    }
    const number = toNumber(arg);
    if (isError(number)) {
      return number;
    }
    out.push(number);
  }
  return out;
}

/** An argument as a number, or the error it is or converts to. */
export function numberArg(arg: Arg): number | ErrorValue {
  const value = scalar(arg);
  return isError(value) ? value : toNumber(value);
}

export function define(fn: SpreadsheetFunction): SpreadsheetFunction {
  return fn;
}
