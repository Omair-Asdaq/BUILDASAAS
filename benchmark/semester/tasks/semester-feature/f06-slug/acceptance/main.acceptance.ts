import { describe, expect, it } from 'vitest';
import { slugify } from '../snapshot/src/index.js';

describe('f06-slug acceptance', () => {
  it('case 1: an accented title (v0)', () => {
    expect(slugify('Café No0 42!')).toEqual("cafe-no0-42");
  });
  it('case 2: punctuation collapses', () => {
    expect(slugify('  Hello,   World  ')).toEqual("hello-world");
  });
});
