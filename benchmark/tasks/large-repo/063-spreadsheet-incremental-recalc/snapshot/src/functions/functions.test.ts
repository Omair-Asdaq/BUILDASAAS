import { describe, expect, it } from 'vitest';
import { FixedClock } from '../clock.js';
import { Workbook } from '../model/workbook.js';
import { errorValue } from '../values.js';

function sheet(cells: Record<string, string | number | boolean>, clock?: FixedClock): Workbook {
  const workbook = new Workbook(clock === undefined ? {} : { clock });
  workbook.setCells(cells);
  return workbook;
}

describe('functions', () => {
  it('adds up ranges, passing over text and empty cells, and lets errors through', () => {
    const workbook = sheet({ A1: 1, A2: 'x', A3: 4, B1: '=SUM(A1:A4)', B2: '=AVERAGE(A1:A4)', B3: '=COUNT(A1:A4)', B4: '=COUNTA(A1:A4)', B5: '=SUM(A1, "2", TRUE)' });
    expect(['B1', 'B2', 'B3', 'B4', 'B5'].map((a) => workbook.getValue(a))).toEqual([5, 2.5, 2, 3, 4]);
    workbook.setCell('A2', '=1/0');
    expect(workbook.getValue('B1')).toEqual(errorValue('#DIV/0!'));
  });

  it('works out operators the way spreadsheets do', () => {
    const workbook = sheet({ A1: '=-2^2', A2: '=2^3^2', A3: '=1+2*3', A4: '=50%', A5: '="a"&1', A6: '=A9=0', A7: '="B"="b"', A8: '=1/0+"x"' });
    expect(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'].map((a) => workbook.getValue(a))).toEqual([4, 64, 7, 0.5, 'a1', true, true]);
    expect(workbook.getValue('A8')).toEqual(errorValue('#DIV/0!'));
  });

  it('decides with IF, IFERROR, AND and OR', () => {
    const workbook = sheet({ A1: 5, B1: '=IF(A1>3, "big", "small")', B2: '=IFERROR(1/0, "none")', B3: '=AND(A1>1, A1<10)', B4: '=OR(A1>10, FALSE)', B5: '=IF(A1>9, 1)' });
    expect(['B1', 'B2', 'B3', 'B4', 'B5'].map((a) => workbook.getValue(a))).toEqual(['big', 'none', true, false, false]);
  });

  it('looks values up', () => {
    const workbook = sheet({
      A1: 1, B1: 'one', A2: 5, B2: 'five', A3: 10, B3: 'ten',
      D1: '=VLOOKUP(5, A1:B3, 2, FALSE)', D2: '=VLOOKUP(7, A1:B3, 2)', D3: '=VLOOKUP(7, A1:B3, 2, FALSE)',
      D4: '=INDEX(A1:B3, 3, 2)', D5: '=MATCH(10, A1:A3, 0)', D6: '=CHOOSE(2, "a", "b")',
    });
    expect(['D1', 'D2', 'D4', 'D5', 'D6'].map((a) => workbook.getValue(a))).toEqual(['five', 'five', 'ten', 3, 'b']);
    expect(workbook.getValue('D3')).toEqual(errorValue('#N/A'));
  });

  it('counts and sums by criteria', () => {
    const workbook = sheet({ A1: 'apple', A2: 'pear', A3: 'apricot', B1: 3, B2: 4, B3: 5, C1: '=SUMIF(A1:A3, "ap*", B1:B3)', C2: '=COUNTIF(B1:B3, ">3")', C3: '=COUNTIF(A1:A3, "<>pear")', C4: '=AVERAGEIF(B1:B3, ">=4")' });
    expect(['C1', 'C2', 'C3', 'C4'].map((a) => workbook.getValue(a))).toEqual([8, 2, 2, 4.5]);
  });

  it('handles text', () => {
    const workbook = sheet({ A1: '  Ada  Lovelace ', B1: '=TRIM(A1)', B2: '=UPPER(LEFT(B1, 3))', B3: '=LEN(B1)', B4: '=MID(B1, 5, 4)', B5: '=SUBSTITUTE(B1, "a", "4")', B6: '=FIND("z", B1)' });
    expect(['B1', 'B2', 'B3', 'B4', 'B5'].map((a) => workbook.getValue(a))).toEqual(['Ada Lovelace', 'ADA', 12, 'Love', 'Ad4 Lovel4ce']);
    expect(workbook.getValue('B6')).toEqual(errorValue('#VALUE!'));
  });

  it('works with dates as serial days, and reads NOW from the clock', () => {
    const clock = new FixedClock(new Date(Date.UTC(2024, 1, 10, 12)));
    const workbook = sheet({ A1: '=DATE(2024, 1, 31)', A2: '=EOMONTH(A1, 1)', A3: '=DAY(EDATE(A1, 1))', A4: '=YEAR(TODAY())', A5: '=NOW()-TODAY()' }, clock);
    expect(['A1', 'A2', 'A3', 'A4', 'A5'].map((a) => workbook.getValue(a))).toEqual([45322, 45351, 29, 2024, 0.5]);
  });
});
