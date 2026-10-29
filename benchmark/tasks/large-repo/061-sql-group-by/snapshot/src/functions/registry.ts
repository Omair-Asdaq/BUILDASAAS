import { SqlError } from '../errors.js';
import type { Value } from '../values.js';

export interface SqlFunction {
  /** Upper-cased. */
  readonly name: string;
  readonly minArgs: number;
  /** `null` for any number of arguments from `minArgs` up. */
  readonly maxArgs: number | null;
  call(args: readonly Value[]): Value;
}

/** The functions a query may call, by name, case-insensitively. */
export class FunctionRegistry {
  private readonly functions = new Map<string, SqlFunction>();

  register(fn: SqlFunction): void {
    this.functions.set(fn.name.toUpperCase(), fn);
  }

  registerAll(fns: readonly SqlFunction[]): void {
    for (const fn of fns) {
      this.register(fn);
    }
  }

  has(name: string): boolean {
    return this.functions.has(name.toUpperCase());
  }

  get(name: string): SqlFunction {
    const fn = this.functions.get(name.toUpperCase());
    if (fn === undefined) {
      throw new SqlError('unknown_function', `no function named ${name}`);
    }
    return fn;
  }

  checkArity(fn: SqlFunction, count: number): void {
    if (count < fn.minArgs || (fn.maxArgs !== null && count > fn.maxArgs)) {
      const expected =
        fn.maxArgs === null ? `at least ${fn.minArgs}` : fn.minArgs === fn.maxArgs ? `${fn.minArgs}` : `${fn.minArgs} to ${fn.maxArgs}`;
      throw new SqlError('wrong_arguments', `${fn.name} takes ${expected} argument(s), not ${count}`);
    }
  }

  names(): string[] {
    return [...this.functions.keys()].sort();
  }
}
