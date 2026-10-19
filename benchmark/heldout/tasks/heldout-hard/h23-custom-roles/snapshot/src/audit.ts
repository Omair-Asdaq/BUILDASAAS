export interface AuditEntry {
  /** 1, 2, 3, … in the order the changes were made. */
  seq: number;
  actor: string;
  action: string;
  target: string;
  detail: string | null;
}

/** Every change, by whom it was made. Append-only. */
export class AuditLog {
  private readonly log: AuditEntry[] = [];

  record(actor: string, action: string, target: string, detail?: string): void {
    this.log.push({ seq: this.log.length + 1, actor, action, target, detail: detail ?? null });
  }

  entries(): AuditEntry[] {
    return this.log.map((entry) => ({ ...entry }));
  }

  /** The entries for one target, oldest first. */
  forTarget(target: string): AuditEntry[] {
    return this.entries().filter((entry) => entry.target === target);
  }
}
