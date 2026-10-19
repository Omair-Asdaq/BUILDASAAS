// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { diffLines } from '../snapshot/src/diff.js';

describe('diffLines', () => {
  it('marks removed and added lines around the common ones', () => {
    expect(diffLines('a\nb\nc', 'a\nc')).toEqual(['  a', '- b', '  c']);
    expect(diffLines('a\nb', 'a\nx\nb')).toEqual(['  a', '+ x', '  b']);
    expect(diffLines('a\nb\nc', 'a\nx\nc')).toEqual(['  a', '- b', '+ x', '  c']);
    expect(diffLines('same', 'same')).toEqual(['  same']);
  });

  it('follows the walk exactly on a larger change', () => {
    expect(diffLines('one\ntwo\nthree\nfour', 'zero\none\nthree\nfive\nfour')).toEqual([
      '+ zero',
      '  one',
      '- two',
      '  three',
      '+ five',
      '  four',
    ]);
  });

  it('treats empty text as one empty line, and a trailing newline as a last empty line', () => {
    expect(diffLines('', '')).toEqual(['  ']);
    expect(diffLines('', 'a')).toEqual(['- ', '+ a']);
    expect(diffLines('a\n', 'a')).toEqual(['  a', '- ']);
  });

  it('lists every removal before the additions when nothing is common', () => {
    expect(diffLines('x\ny', 'p\nq')).toEqual(['- x', '- y', '+ p', '+ q']);
  });
});
