import { allocate } from './allocate.js';

export interface Payer {
  id: string;
  weight: number;
}

export interface Share {
  payerId: string;
  amountMinor: number;
}

export function splitInvoice(totalMinor: number, payers: readonly Payer[]): Share[] {
  const amounts = allocate(
    totalMinor,
    payers.map((payer) => payer.weight),
  );
  return payers.map((payer, index) => ({ payerId: payer.id, amountMinor: amounts[index] }));
}
