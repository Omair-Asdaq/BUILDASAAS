import { describe, expect, it } from 'vitest';

import { maskCardNumbers } from './mask.js';

describe('maskCardNumbers', () => {
  it('masks a card number, keeping the last four digits', () => {
    expect(maskCardNumbers('charge 4111111111111111 ok')).toBe('charge ************1111 ok');
  });

  it('leaves short numbers alone', () => {
    expect(maskCardNumbers('order 12345 shipped in 3 days')).toBe('order 12345 shipped in 3 days');
  });
});
