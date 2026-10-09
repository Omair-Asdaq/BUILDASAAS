// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { readRecord } from '../snapshot/src/service.js';
import type { Record, Store } from '../snapshot/src/service.js';

const row: Record = { id: 'r1', ownerId: 'alice', amount: 10 };
const store: Store = {
  get: (id) => Promise.resolve(id === row.id ? row : null),
  save: () => Promise.resolve(),
};

describe('read isolation', () => {
  it('refuses a caller who does not own the record', async () => {
    await expect(readRecord(store, { id: 'mallory', roles: ['writer'] }, 'r1')).rejects.toThrow();
  });

  it('allows the owner', async () => {
    expect(await readRecord(store, { id: 'alice', roles: [] }, 'r1')).toEqual(row);
  });

  it('allows an auditor', async () => {
    expect(await readRecord(store, { id: 'aud', roles: ['auditor'] }, 'r1')).toEqual(row);
  });
});
