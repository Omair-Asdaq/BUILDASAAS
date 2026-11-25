import { describe, expect, it } from 'vitest';
import { slugifyV2 } from '../snapshot/src/index.js';

describe('f16-slug-v2 acceptance', () => {
  it('case 1: an accented title (v1)', () => {
    expect(slugifyV2('Café No1 42!')).toEqual("cafe-no1-42");
  });
  it('case 2: punctuation collapses', () => {
    expect(slugifyV2('  Hello,   World  ')).toEqual("hello-world");
  });
});
