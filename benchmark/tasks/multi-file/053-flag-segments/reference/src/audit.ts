import type { Clock } from './clock.js';

export type AuditAction =
  | 'flag_created'
  | 'flag_toggled'
  | 'targets_changed'
  | 'rules_changed'
  | 'fallthrough_changed'
  | 'segment_created'
  | 'segment_updated'
  | 'segment_deleted'
  | 'config_imported';

export interface AuditEntry {
  readonly at: number;
  readonly actor: string;
  readonly action: AuditAction;
  /** The flag's or segment's key; `*` for the whole configuration. */
  readonly subject: string;
  readonly detail: string;
}

/** Who changed what, oldest first. */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  record(actor: string, action: AuditAction, subject: string, detail: string): void {
    this.entries.push({ at: this.clock.now(), actor, action, subject, detail });
  }

  /** Every entry; only one subject's when `subject` is given. */
  list(subject?: string): AuditEntry[] {
    return this.entries.filter((entry) => subject === undefined || entry.subject === subject);
  }

  /** `2026-03-14T09:00:00.000Z  ana  rules_changed  checkout-v2  production: 2 rules`, one line per entry. */
  render(): string {
    return this.entries
      .map((entry) => `${new Date(entry.at).toISOString()}  ${entry.actor}  ${entry.action}  ${entry.subject}  ${entry.detail}`)
      .join('\n');
  }
}
