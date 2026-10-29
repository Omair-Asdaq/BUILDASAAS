import { WorkflowError } from '../errors.js';
import type { HistoryEvent } from '../runtime/history.js';
import type { WorkflowInstance } from '../runtime/instance.js';
import { fromRecord, toRecord } from './serialization.js';
import type { WorkflowStore } from './store.js';

/** Everything a store holds, as text: instances and their histories. */
export interface Backup {
  readonly format: 'flowcraft-backup';
  readonly version: 1;
  readonly instances: readonly string[];
  readonly history: Readonly<Record<string, readonly HistoryEvent[]>>;
}

export function backup(store: WorkflowStore): Backup {
  const instances = store.list();
  return {
    format: 'flowcraft-backup',
    version: 1,
    instances: instances.map(toRecord),
    history: Object.fromEntries(instances.map((instance) => [instance.id, store.history(instance.id)])),
  };
}

/**
 * Loads a backup into an empty store. Each instance is saved as it was, and its history is appended in
 * order, so an engine built over the store carries on from where the backed-up one was.
 */
export function restore(data: Backup, store: WorkflowStore): number {
  if (data.format !== 'flowcraft-backup' || data.version !== 1) {
    throw new WorkflowError('invalid_record', 'not a flowcraft backup this version can read');
  }
  if (store.list().length > 0) {
    throw new WorkflowError('invalid_record', 'a backup is restored into an empty store only');
  }
  for (const record of data.instances) {
    const instance: WorkflowInstance = fromRecord(record);
    store.save(instance);
    for (const event of data.history[instance.id] ?? []) {
      store.append({ instanceId: event.instanceId, type: event.type, at: event.at, detail: event.detail });
    }
  }
  return data.instances.length;
}
