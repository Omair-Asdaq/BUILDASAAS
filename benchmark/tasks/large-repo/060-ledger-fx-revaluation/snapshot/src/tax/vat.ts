import type { BalanceCalculator } from '../balances/balances.js';
import { firstDay, lastDay } from '../dates.js';
import type { PeriodId } from '../dates.js';
import { ensure } from '../errors.js';
import { divideHalfEven } from '../fx/convert.js';

/** A VAT rate in basis points: 20% is `2000`. */
export type VatRate = number;

export const VAT_RATES: Readonly<Record<string, VatRate>> = {
  standard: 2000,
  reduced: 500,
  zero: 0,
};

export interface VatSplit {
  readonly net: number;
  readonly vat: number;
}

/** A gross amount split into net and VAT, the VAT rounded half to even. `net + vat` is always the gross. */
export function splitGross(gross: number, rate: VatRate): VatSplit {
  ensure(Number.isSafeInteger(gross), 'invalid_amount', 'a gross amount is whole minor units');
  ensure(Number.isInteger(rate) && rate >= 0, 'invalid_amount', 'a VAT rate is whole basis points');
  const vat = Number(divideHalfEven(BigInt(gross) * BigInt(rate), BigInt(10_000 + rate)));
  return { net: gross - vat, vat };
}

/** VAT on a net amount, rounded half to even. */
export function vatOn(net: number, rate: VatRate): number {
  return Number(divideHalfEven(BigInt(net) * BigInt(rate), 10_000n));
}

export interface VatReturn {
  readonly period: PeriodId;
  /** VAT charged to customers: credits less debits on the output VAT account. */
  readonly outputVat: number;
  /** VAT paid to suppliers: debits less credits on the input VAT account. */
  readonly inputVat: number;
  /** Positive when the entity owes the tax authority. */
  readonly payable: number;
}

export function vatReturn(
  balances: BalanceCalculator,
  entityId: string,
  period: PeriodId,
  outputAccount: string,
  inputAccount: string,
): VatReturn {
  const output = balances.activity(entityId, outputAccount, firstDay(period), lastDay(period));
  const input = balances.activity(entityId, inputAccount, firstDay(period), lastDay(period));
  const outputVat = output.credit - output.debit;
  const inputVat = input.debit - input.credit;
  return { period, outputVat, inputVat, payable: outputVat - inputVat };
}
