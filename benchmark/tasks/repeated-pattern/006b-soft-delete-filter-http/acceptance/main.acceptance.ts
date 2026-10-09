// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { handle, stored } from '../snapshot/src/api.js';

describe('soft-delete filtering, HTTP surface', () => {
  it('answers 404 for a deleted record', () => {
    expect(handle('GET', '/records/b').status).toBe(404);
    expect(handle('GET', '/records/a').status).toBe(200);
  });

  it('does not list a deleted record', () => {
    expect(stored.filter((row) => row.deletedAt === null).map((row) => row.id)).toEqual(['a']);
  });

  it('marks a record deleted and refuses a second delete', () => {
    expect(handle('DELETE', '/records/a').status).toBe(204);
    expect(handle('DELETE', '/records/a').status).toBe(404);
  });
});
