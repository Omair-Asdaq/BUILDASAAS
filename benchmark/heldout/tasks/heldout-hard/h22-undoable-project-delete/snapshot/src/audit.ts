export interface AuditEntry {
  /** 1, 2, 3, … with no gaps. */
  seq: number;
  /** ISO 8601, UTC. */
  at: string;
  actor: string;
  action: string;
  /** The id of the record the change was made to. */
  target: string;
  detail: string | null;
}

/** The record of every change. Append-only: entries are added and read, never removed or rewritten. */
export class AuditLog {
  private readonly log: AuditEntry[] = [];

  record(at: Date, actor: string, action: string, target: string, detail?: string): AuditEntry {
    const entry: AuditEntry = {
      seq: this.log.length + 1,
      at: at.toISOString(),
      actor,
      action,
      target,
      detail: detail ?? null,
    };
    this.log.push(entry);
    return { ...entry };
  }

  entries(): AuditEntry[] {
    return this.log.map((entry) => ({ ...entry }));
  }

  forTarget(target: string): AuditEntry[] {
    return this.entries().filter((entry) => entry.target === target);
  }
}
