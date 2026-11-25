import { describe, expect, it } from 'vitest';
import { invoiceShare } from '../snapshot/src/index.js';

describe('rp04a-invoiceshare acceptance', () => {
  it('case 1: a third of 20.00 is 6.67, not 6.66', () => {
    expect(invoiceShare(20, 3)).toEqual(6.67);
  });
});
