import { isCellRef } from '../address/a1.js';
import { formatRangeRef } from '../address/range.js';
import type { RangeRef } from '../address/range.js';
import { SheetError } from '../errors.js';

export interface NamedRange {
  /** As it was defined; names match ignoring case. */
  readonly name: string;
  readonly sheet: string;
  readonly range: RangeRef;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_.]*$/;

export function validName(name: string): boolean {
  const upper = name.toUpperCase();
  return NAME.test(name) && !isCellRef(name) && upper !== 'TRUE' && upper !== 'FALSE';
}

/** The workbook's named ranges. Every name points at a range on one sheet. */
export class NameRegistry {
  private readonly names = new Map<string, NamedRange>();

  define(name: string, sheet: string, range: RangeRef): NamedRange {
    if (!validName(name)) {
      throw new SheetError('invalid_name', `'${name}' cannot be a name: use letters, digits, _ and ., starting with a letter, and not an address`);
    }
    const named: NamedRange = { name, sheet, range: { ...range, sheet: null } };
    this.names.set(name.toUpperCase(), named);
    return named;
  }

  get(name: string): NamedRange | undefined {
    return this.names.get(name.toUpperCase());
  }

  has(name: string): boolean {
    return this.names.has(name.toUpperCase());
  }

  remove(name: string): boolean {
    return this.names.delete(name.toUpperCase());
  }

  list(): NamedRange[] {
    return [...this.names.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Names on sheet `from` move to `to`. */
  renameSheet(from: string, to: string): void {
    for (const [key, named] of this.names) {
      if (named.sheet === from) {
        this.names.set(key, { ...named, sheet: to });
      }
    }
  }

  /** Names on a deleted sheet go with it. */
  dropSheet(sheet: string): string[] {
    const dropped: string[] = [];
    for (const [key, named] of this.names) {
      if (named.sheet === sheet) {
        this.names.delete(key);
        dropped.push(named.name);
      }
    }
    return dropped;
  }

  /** Replaces every name's range with what `move` makes of it; a name whose range is gone (`null`) is removed. */
  remap(sheet: string, move: (range: RangeRef) => RangeRef | null): void {
    for (const [key, named] of this.names) {
      if (named.sheet !== sheet) {
        continue;
      }
      const range = move(named.range);
      if (range === null) {
        this.names.delete(key);
      } else {
        this.names.set(key, { ...named, range });
      }
    }
  }

  describe(named: NamedRange): string {
    return `${named.name} = ${formatRangeRef({ ...named.range, sheet: named.sheet })}`;
  }
}
