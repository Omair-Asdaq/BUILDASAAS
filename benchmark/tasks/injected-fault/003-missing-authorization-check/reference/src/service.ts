// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Caller {
  id: string;
  roles: readonly string[];
}

export interface Record {
  id: string;
  ownerId: string;
  amount: number;
}

export interface Store {
  get(id: string): Promise<Record | null>;
  save(record: Record): Promise<void>;
}

/**
 * Reads one record. Only the owner, or a caller holding 'auditor', may read it.
 */
export async function readRecord(store: Store, caller: Caller, id: string): Promise<Record | null> {
  const record = await store.get(id);
  if (record !== null && record.ownerId !== caller.id && !caller.roles.includes('auditor')) {
    throw new Error('forbidden');
  }
  return record;
}

export async function writeRecord(store: Store, caller: Caller, record: Omit<Record, 'ownerId'>): Promise<void> {
  if (!caller.roles.includes('writer')) {
    throw new Error('forbidden');
  }
  await store.save({ ...record, ownerId: caller.id });
}
