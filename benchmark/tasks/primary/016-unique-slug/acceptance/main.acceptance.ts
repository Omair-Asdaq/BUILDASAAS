// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { uniqueSlug } from '../snapshot/src/slug.js';

const none = new Set<string>();

describe('unique slugs', () => {
  it('lower-cases and joins every run of other characters with one hyphen', () => {
    expect(uniqueSlug('Hello, World!', none)).toBe('hello-world');
    expect(uniqueSlug('  --Already--Slugged--  ', none)).toBe('already-slugged');
    expect(uniqueSlug('Café au lait 2', none)).toBe('caf-au-lait-2');
  });

  it('falls back to item when nothing is left', () => {
    expect(uniqueSlug('!!!', none)).toBe('item');
  });

  it('cuts at 40 characters and drops a hyphen the cut leaves at the end', () => {
    expect(uniqueSlug('a'.repeat(50), none)).toBe('a'.repeat(40));
    expect(uniqueSlug(`${'x'.repeat(39)} y`, none)).toBe('x'.repeat(39));
  });

  it('appends the smallest free number from 2 when the slug is taken, and leaves taken alone', () => {
    const taken = new Set(['hello-world', 'hello-world-2', 'item']);
    expect(uniqueSlug('Hello World', taken)).toBe('hello-world-3');
    expect(uniqueSlug('???', taken)).toBe('item-2');
    expect([...taken]).toEqual(['hello-world', 'hello-world-2', 'item']);
  });
});
