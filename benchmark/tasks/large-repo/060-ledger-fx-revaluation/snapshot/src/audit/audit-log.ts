/** What happened, to which entity, and what about it. Kept in order; never edited. */
export interface AuditEvent {
  readonly seq: number;
  readonly type: string;
  readonly entityId: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

export class AuditLog {
  private readonly events: AuditEvent[] = [];

  record(type: string, entityId: string, detail: Record<string, unknown> = {}): AuditEvent {
    const event: AuditEvent = { seq: this.events.length + 1, type, entityId, detail: { ...detail } };
    this.events.push(event);
    return event;
  }

  list(filter: { entityId?: string; type?: string } = {}): AuditEvent[] {
    return this.events.filter(
      (event) =>
        (filter.entityId === undefined || event.entityId === filter.entityId) &&
        (filter.type === undefined || event.type === filter.type),
    );
  }

  last(): AuditEvent | undefined {
    return this.events[this.events.length - 1];
  }

  get size(): number {
    return this.events.length;
  }
}
