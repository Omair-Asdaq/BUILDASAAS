import { AuditError } from './errors.js';
import type { AuditInput, AuditRecord, Detail } from './events.js';

/** Records by id, in the order they were written. */
export class RecordStore {
  private readonly records = new Map<string, AuditRecord>();
  private nextId = 1;

  append(input: AuditInput, at: number): AuditRecord {
    const record: AuditRecord = {
      id: `rec_${String(this.nextId).padStart(6, '0')}`,
      at,
      tenant: input.tenant,
      actor: input.actor,
      action: input.action,
      category: input.category,
      subject: input.subject,
      details: { ...(input.details ?? {}) },
    };
    this.nextId += 1;
    this.records.set(record.id, record);
    return record;
  }

  get(id: string): AuditRecord | undefined {
    return this.records.get(id);
  }

  require(id: string): AuditRecord {
    const record = this.records.get(id);
    if (record === undefined) {
      throw new AuditError('unknown_record', `there is no record ${id}`);
    }
    return record;
  }

  /** Replaces a record's details, the only part of a record that ever changes. */
  replaceDetails(id: string, details: Readonly<Record<string, Detail>>): AuditRecord {
    const record = { ...this.require(id), details: { ...details } };
    this.records.set(id, record);
    return record;
  }

  /** Every record, oldest first. */
  all(): AuditRecord[] {
    return [...this.records.values()];
  }

  /** Deletes the records with these ids; returns how many there were. */
  delete(ids: Iterable<string>): number {
    let deleted = 0;
    for (const id of ids) {
      if (this.records.delete(id)) {
        deleted += 1;
      }
    }
    return deleted;
  }

  get size(): number {
    return this.records.size;
  }
}
