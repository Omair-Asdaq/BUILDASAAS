import { StockError } from '../errors.js';

export type PackUnit = 'each' | 'inner' | 'case';

export interface Sku {
  readonly code: string;
  readonly description: string;
  /** Eaches in an inner pack and in a case, when the SKU comes in them. */
  readonly packs: { readonly inner?: number; readonly case?: number };
  /** Tracked by the supplier's lots, with expiries. */
  readonly lotTracked: boolean;
  /** Days from receipt to expiry, for lot-tracked SKUs received without an expiry. */
  readonly shelfLifeDays: number | null;
  readonly unitWeightGrams: number;
  readonly unitCost: number;
}

export interface SkuInput {
  code: string;
  description?: string;
  packs?: { inner?: number; case?: number };
  lotTracked?: boolean;
  shelfLifeDays?: number | null;
  unitWeightGrams?: number;
  unitCost?: number;
}

function positive(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new StockError('invalid_input', `${what} must be a positive whole number`);
  }
  return value;
}

export function checkSku(input: SkuInput): Sku {
  if (!/^[A-Z0-9][A-Z0-9-]{2,19}$/.test(input.code)) {
    throw new StockError('invalid_input', `'${input.code}' is not a SKU code`);
  }
  const inner = input.packs?.inner === undefined ? undefined : positive(input.packs.inner, 'an inner pack');
  const caseSize = input.packs?.case === undefined ? undefined : positive(input.packs.case, 'a case');
  if (inner !== undefined && caseSize !== undefined && caseSize % inner !== 0) {
    throw new StockError('invalid_input', `${input.code}: a case (${caseSize}) must hold whole inner packs (${inner})`);
  }
  const shelfLifeDays = input.shelfLifeDays === undefined || input.shelfLifeDays === null ? null : positive(input.shelfLifeDays, 'shelf life');
  return {
    code: input.code,
    description: input.description ?? input.code,
    packs: { ...(inner === undefined ? {} : { inner }), ...(caseSize === undefined ? {} : { case: caseSize }) },
    lotTracked: input.lotTracked ?? false,
    shelfLifeDays,
    unitWeightGrams: input.unitWeightGrams ?? 0,
    unitCost: input.unitCost ?? 0,
  };
}

export function packSize(sku: Sku, unit: PackUnit): number {
  if (unit === 'each') {
    return 1;
  }
  const size = sku.packs[unit];
  if (size === undefined) {
    throw new StockError('invalid_input', `${sku.code} does not come in ${unit === 'case' ? 'cases' : 'inner packs'}`);
  }
  return size;
}

export function toEaches(sku: Sku, quantity: number, unit: PackUnit = 'each'): number {
  return quantity * packSize(sku, unit);
}

/** A quantity in eaches as whole cases, then inner packs, then eaches. */
export function breakdown(sku: Sku, eaches: number): { cases: number; inners: number; eaches: number } {
  let rest = eaches;
  const cases = sku.packs.case === undefined ? 0 : Math.floor(rest / sku.packs.case);
  rest -= cases * (sku.packs.case ?? 0);
  const inners = sku.packs.inner === undefined ? 0 : Math.floor(rest / sku.packs.inner);
  rest -= inners * (sku.packs.inner ?? 0);
  return { cases, inners, eaches: rest };
}

export function formatQuantity(sku: Sku, eaches: number): string {
  const parts = breakdown(sku, eaches);
  const out = [
    ...(parts.cases > 0 ? [`${parts.cases} cs`] : []),
    ...(parts.inners > 0 ? [`${parts.inners} in`] : []),
    ...(parts.eaches > 0 || eaches === 0 ? [`${parts.eaches} ea`] : []),
  ];
  return out.join(' + ');
}
