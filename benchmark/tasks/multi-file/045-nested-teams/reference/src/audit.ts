import { principalKey } from './grants.js';
import type { Decision } from './policy.js';

export interface AuditEntry {
  readonly at: number;
  readonly decision: Decision;
  readonly text: string;
}

/**
 * One line that says what was decided and why:
 * `ana may write roadmap: editor via team:design on product`,
 * `ana may write roadmap: editor via team:design (through team:web, team:frontend) on product` when the
 * grant reaches ana through sub-teams,
 * `ana may not delete roadmap: editor via team:design on product, which does not allow it`,
 * `ana may not read roadmap: no grant reaches them`, or `...: the account is deactivated`.
 */
export function explain(decision: Decision): string {
  const subject = `${decision.userId} ${decision.allowed ? 'may' : 'may not'} ${decision.action} ${decision.resourceId}`;
  if (decision.inactive) {
    return `${subject}: the account is deactivated`;
  }
  if (decision.role === null || decision.via === null) {
    return `${subject}: no grant reaches them`;
  }
  const below = decision.via.through.slice(0, -1);
  const through = below.length === 0 ? '' : ` (through ${below.map((id) => `team:${id}`).join(', ')})`;
  const source = `${decision.role} via ${principalKey(decision.via.principal)}${through} on ${decision.via.resourceId}`;
  return decision.allowed ? `${subject}: ${source}` : `${subject}: ${source}, which does not allow it`;
}

/** Append-only: every check the service makes is recorded, allowed or not. */
export class AuditLog {
  private readonly log: AuditEntry[] = [];
  private readonly clock: () => number;

  constructor(clock: () => number) {
    this.clock = clock;
  }

  record(decision: Decision): AuditEntry {
    const entry = { at: this.clock(), decision, text: explain(decision) };
    this.log.push(entry);
    return entry;
  }

  entries(): AuditEntry[] {
    return [...this.log];
  }

  forUser(userId: string): AuditEntry[] {
    return this.log.filter((entry) => entry.decision.userId === userId);
  }

  denied(): AuditEntry[] {
    return this.log.filter((entry) => !entry.decision.allowed);
  }
}
