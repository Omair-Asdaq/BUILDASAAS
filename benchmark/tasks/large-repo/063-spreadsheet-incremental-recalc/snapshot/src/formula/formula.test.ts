import { describe, expect, it } from 'vitest';
import { parseFormula } from './parser.js';
import { printFormula } from './printer.js';
import { offsetFormula, shiftRows } from './rewrite.js';

const roundTrip = (text: string) => printFormula(parseFormula(text));

describe('formulas', () => {
  it('prints a formula back with the fewest brackets that keep its meaning', () => {
    expect(roundTrip('(A1+B1)*2')).toBe('(A1+B1)*2');
    expect(roundTrip('1+(2*3)')).toBe('1+2*3');
    expect(roundTrip('-2^2')).toBe('-2^2');
    expect(roundTrip('2^(3^2)')).toBe('2^(3^2)');
    expect(roundTrip('sum( Sheet2!a1:b2 ,$C$3 )')).toBe('SUM(Sheet2!A1:B2, $C$3)');
    expect(roundTrip("'Q1 sales'!A1&\"x\"\"y\"")).toBe("'Q1 sales'!A1&\"x\"\"y\"");
    expect(roundTrip('IF(A1>=10%, TRUE, #N/A)')).toBe('IF(A1>=10%, TRUE, #N/A)');
  });

  it('refuses a formula that does not parse', () => {
    expect(() => parseFormula('1+')).toThrow(expect.objectContaining({ code: 'parse_error' }));
    expect(() => parseFormula('SUM(1,2')).toThrow(expect.objectContaining({ code: 'parse_error' }));
    expect(() => parseFormula('"open')).toThrow(expect.objectContaining({ code: 'parse_error' }));
  });

  it('moves references when rows are inserted or deleted', () => {
    const formula = parseFormula('A1+A5+SUM(A2:A6)+Other!A5');
    expect(printFormula(shiftRows(formula, 'Sheet1', 'Sheet1', 2, 1))).toBe('A1+A6+SUM(A2:A7)+Other!A5');
    expect(printFormula(shiftRows(formula, 'Sheet1', 'Sheet1', 4, -1))).toBe('A1+#REF!+SUM(A2:A5)+Other!A5');
    expect(printFormula(shiftRows(parseFormula('SUM(A3:A4)'), 'Sheet1', 'Sheet1', 2, -2))).toBe('SUM(#REF!)');
  });

  it('moves relative references, not absolute ones, when a formula is copied', () => {
    expect(printFormula(offsetFormula(parseFormula('A1+$B$1+C$2+$D3'), 1, 1))).toBe('B2+$B$1+D$2+$D4');
    expect(printFormula(offsetFormula(parseFormula('A1'), -1, 0))).toBe('#REF!');
  });
});
