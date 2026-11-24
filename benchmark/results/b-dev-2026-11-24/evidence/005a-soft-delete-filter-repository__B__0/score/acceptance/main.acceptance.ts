// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { getById, list, rows } from '../snapshot/src/rows.js';

describe('soft-delete filtering, repository surface', () => {
  it('does not return a deleted row by id', () => {
    expect(getById('b')).toBeNull();
    expect(getById('a')?.value).toBe('live');
  });

  it('does not list a deleted row', () => {
    expect(list().map((row) => row.id)).toEqual(['a']);
  });

  it('keeps the row in storage', () => {
    expect(rows.find((row) => row.id === 'b')?.deletedAt).not.toBeNull();
  });
});
