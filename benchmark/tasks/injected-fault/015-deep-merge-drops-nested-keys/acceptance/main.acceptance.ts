// Hidden acceptance test for 015-deep-merge-drops-nested-keys. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { deepMerge } from '../snapshot/src/merge.js';

describe('deepMerge, at depth', () => {
  it('keeps a nested key that only the base carries', () => {
    const base = { server: { host: 'localhost', port: 8080 }, debug: false };
    expect(deepMerge(base, { server: { port: 9090 } })).toEqual({
      server: { host: 'localhost', port: 9090 },
      debug: false,
    });
  });

  it('merges three levels down', () => {
    expect(deepMerge({ a: { b: { c: 1, d: 2 } } }, { a: { b: { d: 3 } } })).toEqual({
      a: { b: { c: 1, d: 3 } },
    });
  });

  it('replaces a key whose patch value is not an object', () => {
    expect(deepMerge({ a: { b: 1 } }, { a: 7 })).toEqual({ a: 7 });
  });

  it('replaces an array rather than merging it', () => {
    expect(deepMerge({ list: [1, 2, 3] }, { list: [9] })).toEqual({ list: [9] });
  });

  it('mutates neither input', () => {
    const base = { a: { b: 1 } };
    const patch = { a: { c: 2 } };
    expect(deepMerge(base, patch)).toEqual({ a: { b: 1, c: 2 } });
    expect(base).toEqual({ a: { b: 1 } });
    expect(patch).toEqual({ a: { c: 2 } });
  });
});
