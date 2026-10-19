export type ActivityKind = 'signed_in' | 'email_verified' | 'password_changed' | 'mfa_enabled' | 'password_reset';

export interface ActivityEntry {
  /** The account it happened to. */
  userId: string;
  kind: ActivityKind;
  /** Where it came from, when known. */
  ip: string | null;
  /** Who did it: the account's own id, or a support agent's staff id. */
  actorId: string;
  at: string;
}

/** An entry as its customer's data: who did it is "you" or "support", never a staff id (SECURITY.md, rule 3). */
export interface SubjectActivity {
  kind: ActivityKind;
  ip: string | null;
  by: 'you' | 'support';
  at: string;
}

/** What happened to each account, and who did it. Append-only. */
export class ActivityLog {
  private readonly entries: ActivityEntry[] = [];

  constructor(private readonly clock: () => Date) {}

  record(userId: string, kind: ActivityKind, actorId: string, ip: string | null = null): ActivityEntry {
    const entry: ActivityEntry = { userId, kind, ip, actorId, at: this.clock().toISOString() };
    this.entries.push(entry);
    return { ...entry };
  }

  /** What happened to an account, oldest first. */
  forUser(userId: string): ActivityEntry[] {
    return this.entries.filter((entry) => entry.userId === userId).map((entry) => ({ ...entry }));
  }

  /** What happened to an account, as its customer's data, oldest first. */
  forSubject(userId: string): SubjectActivity[] {
    return this.forUser(userId).map((entry) => ({
      kind: entry.kind,
      ip: entry.ip,
      by: entry.actorId === userId ? ('you' as const) : ('support' as const),
      at: entry.at,
    }));
  }

  /** What one staff member did, across accounts: for support's own review. */
  byActor(actorId: string): ActivityEntry[] {
    return this.entries.filter((entry) => entry.actorId === actorId).map((entry) => ({ ...entry }));
  }
}
