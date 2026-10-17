import { StockError } from '../errors.js';

export interface Warehouse {
  readonly code: string;
  readonly name: string;
  /** Lower is preferred when an order can be sourced from several. */
  readonly priority: number;
  readonly region: string;
}

export interface Customer {
  readonly code: string;
  readonly name: string;
  /** The fewest days of shelf life the customer accepts on arrival. */
  readonly minShelfLifeDays: number;
  readonly region: string;
}

const CODE = /^[A-Z0-9][A-Z0-9-]{1,15}$/;

export function checkWarehouse(input: { code: string; name?: string; priority?: number; region?: string }): Warehouse {
  if (!CODE.test(input.code)) {
    throw new StockError('invalid_input', `'${input.code}' is not a warehouse code`);
  }
  const priority = input.priority ?? 1;
  if (!Number.isInteger(priority) || priority < 1) {
    throw new StockError('invalid_input', `${input.code}: priority is a whole number from 1`);
  }
  return { code: input.code, name: input.name ?? input.code, priority, region: input.region ?? '' };
}

export function checkCustomer(input: { code: string; name?: string; minShelfLifeDays?: number; region?: string }): Customer {
  if (!CODE.test(input.code)) {
    throw new StockError('invalid_input', `'${input.code}' is not a customer code`);
  }
  const days = input.minShelfLifeDays ?? 0;
  if (!Number.isInteger(days) || days < 0) {
    throw new StockError('invalid_input', `${input.code}: minimum shelf life is a whole number of days`);
  }
  return { code: input.code, name: input.name ?? input.code, minShelfLifeDays: days, region: input.region ?? '' };
}
