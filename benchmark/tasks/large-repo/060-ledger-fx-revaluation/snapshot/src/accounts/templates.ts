import type { AccountInput } from './account.js';

/**
 * The chart a new entity usually starts from. Codes follow the group's numbering: 1xxx assets, 2xxx
 * liabilities, 3xxx equity, 4xxx income, 5xxx–6xxx expenses, 7xxx other income and expense.
 */
export const STANDARD_CHART: readonly AccountInput[] = [
  { code: '1000', name: 'Cash and bank', type: 'asset' },
  { code: '1100', name: 'Bank current account', type: 'asset', parent: '1000' },
  { code: '1200', name: 'Trade receivables', type: 'asset' },
  { code: '1300', name: 'Inventory', type: 'asset' },
  { code: '1500', name: 'Equipment', type: 'asset' },
  { code: '2000', name: 'Trade payables', type: 'liability' },
  { code: '2100', name: 'Accrued expenses', type: 'liability' },
  { code: '2500', name: 'Bank loan', type: 'liability' },
  { code: '3000', name: 'Share capital', type: 'equity' },
  { code: '3200', name: 'Retained earnings', type: 'equity' },
  { code: '4000', name: 'Sales', type: 'income' },
  { code: '4100', name: 'Service revenue', type: 'income' },
  { code: '5000', name: 'Cost of sales', type: 'expense' },
  { code: '6000', name: 'Salaries', type: 'expense' },
  { code: '6100', name: 'Rent', type: 'expense' },
  { code: '6200', name: 'Bank charges', type: 'expense' },
];

/** The standard chart, with any account the caller overrides (same code) replaced and extras added. */
export function chartWith(overrides: readonly AccountInput[] = []): AccountInput[] {
  const byCode = new Map(STANDARD_CHART.map((input) => [input.code, input]));
  for (const input of overrides) {
    byCode.set(input.code, input);
  }
  const ordered = [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
  // A parent must be added before its children, whatever the codes say.
  const out: AccountInput[] = [];
  const placed = new Set<string>();
  let remaining = ordered;
  while (remaining.length > 0) {
    const next = remaining.filter((input) => input.parent === undefined || placed.has(input.parent));
    if (next.length === 0) {
      out.push(...remaining);
      break;
    }
    for (const input of next) {
      out.push(input);
      placed.add(input.code);
    }
    remaining = remaining.filter((input) => !placed.has(input.code));
  }
  return out;
}
