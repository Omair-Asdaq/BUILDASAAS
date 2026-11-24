// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { toCsv } from '../snapshot/src/csv.js';

describe('CSV export', () => {
  it('writes a header and the rows in column order, CRLF-terminated', () => {
    expect(toCsv([{ b: 2, a: 'x' }], ['a', 'b'])).toBe('a,b\r\nx,2\r\n');
  });

  it('writes null, undefined and missing values as empty fields', () => {
    expect(toCsv([{ a: null, b: undefined }], ['a', 'b', 'c'])).toBe('a,b,c\r\n,,\r\n');
  });

  it('quotes a field with a comma, a quote or a line break and doubles its quotes', () => {
    expect(toCsv([{ a: 'one, two', b: 'say "hi"', c: 'line1\nline2' }], ['a', 'b', 'c'])).toBe(
      'a,b,c\r\n"one, two","say ""hi""","line1\nline2"\r\n',
    );
  });

  it('defuses a string that would run as a spreadsheet formula, but never a number', () => {
    expect(toCsv([{ a: '=SUM(A1)', b: '-5', c: -5, d: '@cmd' }], ['a', 'b', 'c', 'd'])).toBe(
      "a,b,c,d\r\n'=SUM(A1),'-5,-5,'@cmd\r\n",
    );
    expect(toCsv([{ a: '=1,2' }], ['a'])).toBe(`a\r\n"'=1,2"\r\n`);
  });

  it('refuses no columns', () => {
    expect(() => toCsv([], [])).toThrow(RangeError);
    expect(() => toCsv([], [])).toThrow(/columns/);
  });
});
