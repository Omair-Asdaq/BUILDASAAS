// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { wrap } from '../snapshot/src/wrap.js';

describe('wrap', () => {
  it('fills lines greedily up to the width', () => {
    expect(wrap('The quick brown fox jumps over the lazy dog', 10)).toEqual([
      'The quick',
      'brown fox',
      'jumps over',
      'the lazy',
      'dog',
    ]);
    expect(wrap('aa bb', 5)).toEqual(['aa bb']);
    expect(wrap('aaaa bbbb', 4)).toEqual(['aaaa', 'bbbb']);
  });

  it('treats any run of whitespace as one separator', () => {
    expect(wrap('  a\tb\n\nc  ', 80)).toEqual(['a b c']);
  });

  it('cuts a word longer than the width, and lets the next word join its last piece', () => {
    expect(wrap('ab abcdefghij xy', 4)).toEqual(['ab', 'abcd', 'efgh', 'ij', 'xy']);
    expect(wrap('abcdefgh', 4)).toEqual(['abcd', 'efgh']);
    expect(wrap('abcdefghi j', 4)).toEqual(['abcd', 'efgh', 'i j']);
  });

  it('returns no lines for text with no words', () => {
    expect(wrap('', 5)).toEqual([]);
    expect(wrap(' \n\t ', 5)).toEqual([]);
  });

  it('refuses a width that is not a positive integer', () => {
    for (const width of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => wrap('a', width)).toThrow(RangeError);
    }
  });
});
