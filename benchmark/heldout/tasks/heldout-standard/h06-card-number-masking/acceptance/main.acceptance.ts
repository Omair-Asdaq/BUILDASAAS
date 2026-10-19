// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { maskCardNumbers } from '../snapshot/src/mask.js';

describe('masking card numbers, after the fix', () => {
  it('masks a grouped number and keeps its separators', () => {
    expect(maskCardNumbers('card 4111 1111 1111 1111 declined')).toBe('card **** **** **** 1111 declined');
    expect(maskCardNumbers('card 4111-1111-1111-1111')).toBe('card ****-****-****-1111');
    expect(maskCardNumbers('amex 3782 822463 10005.')).toBe('amex **** ****** *0005.');
  });

  it('masks every card number in a line', () => {
    expect(maskCardNumbers('paid 4111111111111111 then 5555555555554444 ok')).toBe(
      'paid ************1111 then ************4444 ok',
    );
  });

  it('leaves a number that fails the Luhn check alone', () => {
    expect(maskCardNumbers('order 1234567890123456 shipped')).toBe('order 1234567890123456 shipped');
    expect(maskCardNumbers('ref 4111 1111 1111 1112')).toBe('ref 4111 1111 1111 1112');
  });

  it('leaves a number glued to a letter or a digit, or mixing separators, alone', () => {
    expect(maskCardNumbers('id x4111111111111111')).toBe('id x4111111111111111');
    expect(maskCardNumbers('41111111111111111111')).toBe('41111111111111111111');
    expect(maskCardNumbers('4111 1111-1111 1111')).toBe('4111 1111-1111 1111');
  });

  it('still masks the plain case', () => {
    expect(maskCardNumbers('charge 4111111111111111 ok')).toBe('charge ************1111 ok');
  });
});
