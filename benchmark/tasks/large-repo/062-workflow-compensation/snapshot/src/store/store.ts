import { WorkflowError } from '../errors.js';
import type { HistoryEvent, NewEvent } from '../runtime/history.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import { fromRecord, toRecord } from './serialization.js';

/** Where instances and their histories live. An engine keeps nothing that is not also here. */
export interface WorkflowStore {
  /** Saves the instance, bumping its revision; refuses a copy older than the stored one. */
  save(instance: WorkflowInstance): void;
  load(id: string): WorkflowInstance;
  find(id: string): WorkflowInstance | undefined;
  list(): WorkflowInstance[];
  append(event: NewEvent): HistoryEvent;
  history(id: string): HistoryEvent[];
  byIdempotencyKey(key: string): string | undefined;
}

/** A store in memory that behaves like a durable one: every read returns a fresh copy of what was saved. */
export class MemoryStore implements WorkflowStore {
  private readonly records = new Map<string, string>();
  private readonly events = new Map<string, HistoryEvent[]>();
  private readonly keys = new Map<string, string>();

  save(instance: WorkflowInstance): void {
    const existing = this.records.get(instance.id);
    if (existing !== undefined && fromRecord(existing).revision !== instance.revision) {
      throw new WorkflowError('invalid_record', `instance ${instance.id} was saved by someone else since it was read`);
    }
    instance.revision += 1;
    this.records.set(instance.id, toRecord(instance));
    if (instance.idempotencyKey !== null) {
      this.keys.set(instance.idempotencyKey, instance.id);
    }
  }

  load(id: string): WorkflowInstance {
    const instance = this.find(id);
    if (instance === undefined) {
      throw new WorkflowError('unknown_instance', `no instance ${id}`);
    }
    return instance;
  }

  find(id: string): WorkflowInstance | undefined {
    const record = this.records.get(id);
    return record === undefined ? undefined : fromRecord(record);
  }

  list(): WorkflowInstance[] {
    return [...this.records.values()].map(fromRecord).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id, 'en', { numeric: true }));
  }

  append(event: NewEvent): HistoryEvent {
    const list = this.events.get(event.instanceId) ?? [];
    const stored: HistoryEvent = { ...event, seq: list.length + 1, detail: JSON.parse(JSON.stringify(event.detail)) as HistoryEvent['detail'] };
    list.push(stored);
    this.events.set(event.instanceId, list);
    return stored;
  }

  history(id: string): HistoryEvent[] {
    return [...(this.events.get(id) ?? [])];
  }

  byIdempotencyKey(key: string): string | undefined {
    return this.keys.get(key);
  }

  /** Forgets an instance and its history; `false` when there was nothing to forget. */
  delete(id: string): boolean {
    const record = this.records.get(id);
    if (record === undefined) {
      return false;
    }
    const key = fromRecord(record).idempotencyKey;
    if (key !== null) {
      this.keys.delete(key);
    }
    this.records.delete(id);
    this.events.delete(id);
    return true;
  }

  /** How many instances are stored: for tests and the admin view. */
  get size(): number {
    return this.records.size;
  }
}
