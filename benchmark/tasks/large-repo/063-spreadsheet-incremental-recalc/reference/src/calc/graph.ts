/** What one formula cell reads. */
export interface Reads {
  /** The cells it reads, sheet-qualified. */
  readonly precedents: readonly string[];
  /** The named ranges it uses, defined or not. */
  readonly names: readonly string[];
  /** The functions it calls, registered or not. */
  readonly functions: readonly string[];
  readonly volatile: boolean;
}

/** A many-to-many index from symbols (cells, names, functions) to the formula cells that use them. */
class UserIndex {
  private readonly users = new Map<string, Set<string>>();

  add(symbol: string, cell: string): void {
    let set = this.users.get(symbol);
    if (set === undefined) {
      set = new Set();
      this.users.set(symbol, set);
    }
    set.add(cell);
  }

  delete(symbol: string, cell: string): void {
    const set = this.users.get(symbol);
    set?.delete(cell);
    if (set?.size === 0) {
      this.users.delete(symbol);
    }
  }

  of(symbol: string): string[] {
    return [...(this.users.get(symbol) ?? [])];
  }

  clear(): void {
    this.users.clear();
  }
}

/**
 * Who reads whom. For every formula cell: what it reads (see `Reads`); and the reverse, for every cell, name
 * and function, the formula cells that use it.
 */
export class DependencyGraph {
  private readonly reads = new Map<string, Reads>();
  private readonly readers = new UserIndex();
  private readonly nameUsers = new UserIndex();
  private readonly functionUsers = new UserIndex();
  private readonly volatileCells = new Set<string>();

  /** Records what a formula cell reads, replacing what it read before. */
  set(cell: string, reads: Reads): void {
    this.remove(cell);
    const entry: Reads = {
      precedents: [...new Set(reads.precedents)],
      names: [...new Set(reads.names.map((name) => name.toUpperCase()))],
      functions: [...new Set(reads.functions.map((name) => name.toUpperCase()))],
      volatile: reads.volatile,
    };
    this.reads.set(cell, entry);
    entry.precedents.forEach((precedent) => this.readers.add(precedent, cell));
    entry.names.forEach((name) => this.nameUsers.add(name, cell));
    entry.functions.forEach((name) => this.functionUsers.add(name, cell));
    if (entry.volatile) {
      this.volatileCells.add(cell);
    }
  }

  /** Forgets what a cell reads: it no longer holds a formula. */
  remove(cell: string): void {
    const entry = this.reads.get(cell);
    if (entry === undefined) {
      return;
    }
    entry.precedents.forEach((precedent) => this.readers.delete(precedent, cell));
    entry.names.forEach((name) => this.nameUsers.delete(name, cell));
    entry.functions.forEach((name) => this.functionUsers.delete(name, cell));
    this.volatileCells.delete(cell);
    this.reads.delete(cell);
  }

  clear(): void {
    this.reads.clear();
    this.readers.clear();
    this.nameUsers.clear();
    this.functionUsers.clear();
    this.volatileCells.clear();
  }

  precedents(cell: string): readonly string[] {
    return this.reads.get(cell)?.precedents ?? [];
  }

  dependents(cell: string): string[] {
    return this.readers.of(cell);
  }

  /** The formula cells that use a name, defined or not. */
  usersOfName(name: string): string[] {
    return this.nameUsers.of(name.toUpperCase());
  }

  /** The formula cells that call a function, registered or not. */
  usersOfFunction(name: string): string[] {
    return this.functionUsers.of(name.toUpperCase());
  }

  volatile(): string[] {
    return [...this.volatileCells];
  }
}
