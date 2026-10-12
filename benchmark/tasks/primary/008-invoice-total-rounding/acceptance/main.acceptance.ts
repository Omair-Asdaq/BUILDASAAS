// Hidden acceptance test for 008-invoice-total-rounding. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { invoiceTotal } from '../snapshot/src/total.js';

const line = (quantity: number, unitPriceMinor: number, taxPercent = 0) => ({
  description: 'item',
  quantity,
  unitPriceMinor,
  taxPercent,
});

describe('invoice totals', () => {
  it('sums line nets and charges no discount below the threshold', () => {
    expect(invoiceTotal([line(2, 1999)])).toBe(3998);
    expect(invoiceTotal([line(1, 99999)])).toBe(99999);
  });

  it('applies the 10% volume discount at and above 100000, rounded half-up', () => {
    expect(invoiceTotal([line(1, 100000)])).toBe(90000);
    expect(invoiceTotal([line(1, 100005)])).toBe(90004);
    expect(invoiceTotal([line(1, 100004)])).toBe(90004);
  });

  it('computes tax per line on the discounted share and sums it', () => {
    expect(invoiceTotal([line(1, 60000, 20), line(1, 40000, 10)])).toBe(90000 + 14400);
  });

  it('computes tax on the whole line net when there is no discount', () => {
    expect(invoiceTotal([line(1, 10000, 7.5)])).toBe(10000 + 750);
  });

  it('rejects a bad quantity, price or tax rate and names the field', () => {
    expect(() => invoiceTotal([line(0, 100)])).toThrow(RangeError);
    expect(() => invoiceTotal([line(0, 100)])).toThrow(/quantity/);
    expect(() => invoiceTotal([line(1.5, 100)])).toThrow(RangeError);
    expect(() => invoiceTotal([line(1, 0)])).toThrow(/unitPriceMinor/);
    expect(() => invoiceTotal([line(1, 100, 101)])).toThrow(/taxPercent/);
  });

  it('totals nothing for no lines', () => {
    expect(invoiceTotal([])).toBe(0);
  });
});