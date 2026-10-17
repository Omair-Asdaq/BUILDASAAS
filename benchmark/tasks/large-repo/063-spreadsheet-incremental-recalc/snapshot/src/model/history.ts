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

  constructor(private readonly limit = 100) {}

  record(step: EditRecord[]): void {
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
