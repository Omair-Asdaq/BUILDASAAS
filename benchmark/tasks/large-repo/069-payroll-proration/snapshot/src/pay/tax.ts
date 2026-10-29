import type { Bracket, Company } from '../model/company.js';
import { periodsPerYear } from '../model/company.js';
import { roundHalfUp } from '../util/money.js';

/** Tax on an annual amount through the brackets, in (fractional) cents. */
export function annualTax(brackets: readonly Bracket[], annual: number): number {
  let tax = 0;
  let lower = 0;
  for (const bracket of brackets) {
    const upper = bracket.upTo ?? Number.POSITIVE_INFINITY;
    if (annual > lower) {
      tax += ((Math.min(annual, upper) - lower) * bracket.rate) / 100;
    }
    lower = upper;
  }
  return tax;
}

/** A period's income tax: its taxable pay annualised, taxed, and divided back, rounded half up. */
export function incomeTax(company: Company, taxable: number): number {
  const periods = periodsPerYear(company);
  return roundHalfUp(annualTax(company.brackets, Math.max(0, taxable) * periods) / periods);
}

export function marginalRate(company: Company, annual: number): number {
  return company.brackets.find((bracket) => bracket.upTo === null || annual < bracket.upTo)?.rate ?? 0;
}

/** Social security on a period's pay: the company rate on the part still under the yearly cap. */
export function socialSecurity(company: Company, pay: number, baseSoFar: number): { base: number; amount: number } {
  const base = company.socialCap > 0 ? Math.max(0, Math.min(pay, company.socialCap - baseSoFar)) : Math.max(0, pay);
  return { base, amount: roundHalfUp((base * company.socialRate) / 100) };
}

/** Annual tax at a few incomes, for the reports. */
export function taxTable(company: Company, incomes: readonly number[]): { income: number; tax: number; average: number; marginal: number }[] {
  return incomes.map((income) => {
    const tax = roundHalfUp(annualTax(company.brackets, income));
    return { income, tax, average: income === 0 ? 0 : Math.round((tax / income) * 10000) / 100, marginal: marginalRate(company, income) };
  });
}
