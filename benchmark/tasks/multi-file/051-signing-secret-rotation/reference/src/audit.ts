export type AuditType =
  | 'endpoint_registered'
  | 'endpoint_disabled'
  | 'endpoint_enabled'
  | 'secret_rotated'
  | 'secret_overlap_ended'
  | 'delivery_failed';

export interface AuditEntry {
  readonly type: AuditType;
  readonly endpointId: string;
  /** Milliseconds since the epoch. */
  readonly at: number;
  readonly detail: string;
}

/** What happened to the endpoints, for support. It never holds a secret. */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];

  record(entry: AuditEntry): void {
    this.entries.push(entry);
  }

  /** Every entry, oldest first; only one endpoint's when `endpointId` is given. */
  list(endpointId?: string): AuditEntry[] {
    return this.entries.filter((entry) => endpointId === undefined || entry.endpointId === endpointId);
  }

  /** `2026-03-14T09:00:00.000Z  ep_1  endpoint_registered  https://a.example/hooks`, one line per entry. */
  render(endpointId?: string): string {
    return this.list(endpointId)
      .map((entry) => {
        const line = `${new Date(entry.at).toISOString()}  ${entry.endpointId}  ${entry.type}`;
        return entry.detail === '' ? line : `${line}  ${entry.detail}`;
      })
      .join('\n');
  }
}
