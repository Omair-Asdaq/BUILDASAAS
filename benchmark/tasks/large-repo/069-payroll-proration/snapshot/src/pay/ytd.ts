export interface Totals {
  gross: number;
  pretax: number;
  taxable: number;
  tax: number;
  social: number;
  socialBase: number;
  posttax: number;
  net: number;
  byCode: Record<string, number>;
}

export function emptyTotals(): Totals {
  return { gross: 0, pretax: 0, taxable: 0, tax: 0, social: 0, socialBase: 0, posttax: 0, net: 0, byCode: {} };
}

/** Year-to-date totals by employee and year, from approved runs. */
export class YearToDate {
  private readonly totals = new Map<string, Totals>();

  get(employee: string, year: number): Totals {
    const found = this.totals.get(`${employee}|${year}`);
    return found === undefined ? emptyTotals() : { ...found, byCode: { ...found.byCode } };
  }

  add(employee: string, year: number, slip: { gross: number; pretax: number; taxable: number; tax: number; social: number; socialBase: number; posttax: number; net: number; lines: readonly { code: string; amount: number }[] }): void {
    const totals = this.totals.get(`${employee}|${year}`) ?? emptyTotals();
    totals.gross += slip.gross;
    totals.pretax += slip.pretax;
    totals.taxable += slip.taxable;
    totals.tax += slip.tax;
    totals.social += slip.social;
    totals.socialBase += slip.socialBase;
    totals.posttax += slip.posttax;
    totals.net += slip.net;
    for (const line of slip.lines) {
      totals.byCode[line.code] = (totals.byCode[line.code] ?? 0) + line.amount;
    }
    this.totals.set(`${employee}|${year}`, totals);
  }

  /** The employees with totals in a year, sorted. */
  employees(year: number): string[] {
    return [...this.totals.keys()]
      .filter((key) => key.endsWith(`|${year}`))
      .map((key) => key.slice(0, key.indexOf('|')))
      .sort();
  }
}
