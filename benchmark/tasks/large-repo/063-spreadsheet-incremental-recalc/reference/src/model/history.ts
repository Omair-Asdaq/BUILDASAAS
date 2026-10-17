/** One cell's input before and after an edit; `null` is an empty cell. */
export interface EditRecord {
  readonly sheet: string;
  readonly row: number;
  readonly col: number;
  readonly before: string | null;
  readonly after: string | null;
}

/** Undo and redo of edits, one step per edit (a `setCells` call or a paste is one step). */
export class History {
  private readonly undoStack: EditRecord[][] = [];
  private readonly redoStack: EditRecord[][] = [];
  /** The records of the open group; `null` when none is open. */
  private group: EditRecord[] | null = null;
  private depth = 0;

  constructor(private readonly limit = 100) {}

  /** Opens a group: every step recorded until the matching `end()` becomes one step. Groups nest. */
  begin(): void {
    if (this.depth === 0) {
      this.group = [];
    }
    this.depth += 1;
  }

  /** Closes a group; closing the outermost one records its steps as one. */
  end(): void {
    if (this.depth === 0) {
      return;
    }
    this.depth -= 1;
    if (this.depth === 0) {
      const group = this.group ?? [];
      this.group = null;
      this.push(group);
    }
  }

  record(step: EditRecord[]): void {
    if (this.group !== null) {
      this.group.push(...step);
      return;
    }
    this.push(step);
  }

  private push(step: EditRecord[]): void {
    if (step.length === 0) {
      return;
    }
    this.undoStack.push(step);
    if (this.undoStack.length > this.limit) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  takeUndo(): EditRecord[] | undefined {
    const step = this.undoStack.pop();
    if (step !== undefined) {
      this.redoStack.push(step);
    }
    return step;
  }

  takeRedo(): EditRecord[] | undefined {
    const step = this.redoStack.pop();
    if (step !== undefined) {
      this.undoStack.push(step);
    }
    return step;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Structural changes move cells under the records, so they forget them. */
  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
