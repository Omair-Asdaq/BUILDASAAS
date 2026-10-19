export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: string;
}

/** What was done, and by whom. Append-only; an entry never holds a secret (SECURITY.md, rule 1). */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];

  constructor(private readonly clock: () => Date) {}

  record(actor: string, action: string, target: string, detail = ''): void {
    this.entries.push({ at: this.clock().toISOString(), actor, action, target, detail });
  }

  /** Every entry, oldest first. */
  list(): AuditEntry[] {
    return this.entries.map((entry) => ({ ...entry }));
  }
}
