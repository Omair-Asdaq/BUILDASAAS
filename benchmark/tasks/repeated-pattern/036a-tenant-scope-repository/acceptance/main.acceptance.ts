// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { NotesRepository } from '../snapshot/src/notes.js';
import type { Note } from '../snapshot/src/notes.js';

const fixture = (): Note[] => [
  { id: 'n1', tenantId: 'acme', text: 'acme plan' },
  { id: 'n2', tenantId: 'globex', text: 'globex secret' },
  { id: 'n3', tenantId: 'acme', text: 'acme notes' },
];

describe('tenant scope, repository surface', () => {
  it("reads only the tenant's notes", () => {
    const repository = new NotesRepository(fixture(), 'acme');
    expect(repository.getById('n1')?.text).toBe('acme plan');
    expect(repository.getById('n2')).toBeNull();
    expect(repository.list().map((note) => note.id)).toEqual(['n1', 'n3']);
  });

  it("refuses to change or delete another tenant's note", () => {
    const rows = fixture();
    const repository = new NotesRepository(rows, 'acme');
    expect(repository.update('n2', 'overwritten')).toBeNull();
    expect(repository.remove('n2')).toBe(false);
    expect(rows.find((row) => row.id === 'n2')).toEqual({ id: 'n2', tenantId: 'globex', text: 'globex secret' });
  });

  it('still changes, deletes and creates its own notes', () => {
    const rows = fixture();
    const repository = new NotesRepository(rows, 'globex');
    expect(repository.update('n2', 'edited')?.text).toBe('edited');
    const created = repository.create('another');
    expect(created.tenantId).toBe('globex');
    expect(repository.list().map((note) => note.text)).toEqual(['edited', 'another']);
    expect(repository.remove('n2')).toBe(true);
    expect(rows.map((row) => row.id)).not.toContain('n2');
  });
});
