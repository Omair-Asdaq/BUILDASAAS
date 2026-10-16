// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { DocumentStore, VersionConflictError } from '../snapshot/src/documents.js';

describe('optimistic concurrency, store surface', () => {
  it('applies an update made against the current version', () => {
    const store = new DocumentStore();
    store.create('d1', 'first');
    expect(store.update('d1', 'second', 1)).toEqual({ id: 'd1', version: 2, body: 'second' });
    expect(store.update('d1', 'third', 2)).toEqual({ id: 'd1', version: 3, body: 'third' });
  });

  it('refuses a stale update, reports the current version and changes nothing', () => {
    const store = new DocumentStore();
    store.create('d1', 'first');
    store.update('d1', 'alice', 1);
    let caught: unknown;
    try {
      store.update('d1', 'bob', 1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VersionConflictError);
    expect((caught as VersionConflictError).current).toBe(2);
    expect(store.get('d1')).toEqual({ id: 'd1', version: 2, body: 'alice' });
    expect(() => store.update('d1', 'carol', 3)).toThrow(VersionConflictError);
  });

  it('returns null for a document that does not exist', () => {
    expect(new DocumentStore().update('missing', 'x', 1)).toBeNull();
  });
});
