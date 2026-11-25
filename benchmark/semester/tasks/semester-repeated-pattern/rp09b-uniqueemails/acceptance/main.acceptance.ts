import { describe, expect, it } from 'vitest';
import { uniqueEmails } from '../snapshot/src/index.js';

describe('rp09b-uniqueemails acceptance', () => {
  it('case 1: first-seen order is kept', () => {
    expect(uniqueEmails(['z@x', 'a@x', 'z@x'])).toEqual(["z@x","a@x"]);
  });
});
