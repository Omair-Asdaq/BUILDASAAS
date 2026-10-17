import { describe, expect, it } from 'vitest';

import { LedgerError } from './errors.js';
import { loadRateFeed } from './fx/rate-feed.js';
import { RateTable } from './fx/rates.js';

describe('the rate feed', () => {
  it('loads every row, the later of two rows for the same day winning', () => {
    const table = new RateTable();
    const result = loadRateFeed(table, 'base,quote,date,rate\nUSD,EUR,2026-01-30,0.91\nusd,eur,2026-01-31,0.92\nUSD,EUR,2026-01-31,0.93');
    expect(result.loaded).toHaveLength(2);
    expect(result.replaced).toEqual(['USD/EUR@2026-01-31']);
    expect(table.find('USD', 'EUR', '2026-02-02')?.micros).toBe(930_000n);
  });

  it('takes nothing from a feed with a bad row', () => {
    const table = new RateTable();
    let code = '';
    try {
      loadRateFeed(table, 'base,quote,date,rate\nUSD,EUR,2026-01-30,0.91\nUSD,XXX,2026-01-31,0.92');
    } catch (error) {
      code = error instanceof LedgerError ? error.code : 'other';
    }
    expect(code).toBe('invalid_csv');
    expect(table.list('USD', 'EUR')).toEqual([]);
  });
});
