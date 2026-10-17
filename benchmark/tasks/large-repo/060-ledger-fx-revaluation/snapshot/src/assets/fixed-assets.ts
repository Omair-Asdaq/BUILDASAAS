import type { ChartOfAccounts } from '../accounts/chart.js';
import { compareIso, lastDay, nextPeriod, parsePeriod } from '../dates.js';
import type { PeriodId } from '../dates.js';
import type { EntityRegistry } from '../entities/registry.js';
import { LedgerError, ensure } from '../errors.js';
import type { JournalEntry, JournalLine } from '../journal/entry.js';
import type { PostingService } from '../journal/posting.js';
import { money } from '../money.js';

export type DepreciationMethod = 'straight-line' | 'declining-balance';

export interface FixedAssetInput {
  entityId: string;
  id: string;
  name: string;
  /** Functional minor units. */
  cost: number;
  residual: number;
  lifeMonths: number;
  method: DepreciationMethod;
  /** The first period that is charged. */
  startPeriod: PeriodId;
  expenseAccount: string;
  accumulatedAccount: string;
}

export interface FixedAsset extends FixedAssetInput {
  /** The periods already charged, in order. */
  readonly charged: PeriodId[];
}

export interface ScheduleRow {
  readonly period: PeriodId;
  readonly charge: number;
  readonly bookValue: number;
}

/**
 * Straight line spreads cost less residual evenly, the rounding left over falling in the last month.
 * Declining balance charges twice the straight-line rate on the remaining book value, rounded half up to the
 * minor unit, never below the residual, and the last month takes the asset down to it exactly.
 */
export function depreciationSchedule(asset: FixedAssetInput): ScheduleRow[] {
  const depreciable = asset.cost - asset.residual;
  const rows: ScheduleRow[] = [];
  let period = asset.startPeriod;
  let bookValue = asset.cost;
  for (let month = 1; month <= asset.lifeMonths; month += 1) {
    let charge: number;
    if (month === asset.lifeMonths) {
      charge = bookValue - asset.residual;
    } else if (asset.method === 'straight-line') {
      charge = Math.floor(depreciable / asset.lifeMonths);
    } else {
      const rate = 2 / asset.lifeMonths;
      charge = Math.min(Math.floor(bookValue * rate + 0.5), bookValue - asset.residual);
    }
    bookValue -= charge;
    rows.push({ period, charge, bookValue });
    period = nextPeriod(period);
  }
  return rows;
}

export class FixedAssetRegister {
  private readonly assets = new Map<string, FixedAsset>();

  constructor(
    private readonly entities: EntityRegistry,
    private readonly chart: ChartOfAccounts,
    private readonly posting: PostingService,
  ) {}

  add(input: FixedAssetInput): FixedAsset {
    const entity = this.entities.get(input.entityId);
    ensure(!this.assets.has(input.id), 'duplicate_account', `fixed asset ${input.id} already exists`);
    ensure(Number.isSafeInteger(input.cost) && input.cost > 0, 'invalid_amount', 'an asset needs a positive cost');
    ensure(
      Number.isSafeInteger(input.residual) && input.residual >= 0 && input.residual < input.cost,
      'invalid_amount',
      'the residual value must be below the cost',
    );
    ensure(Number.isSafeInteger(input.lifeMonths) && input.lifeMonths > 0, 'invalid_amount', 'the life is a whole number of months');
    parsePeriod(input.startPeriod);
    const expense = this.chart.get(entity.id, input.expenseAccount);
    const accumulated = this.chart.get(entity.id, input.accumulatedAccount);
    ensure(expense.type === 'expense', 'invalid_account', `${expense.code} is not an expense account`);
    ensure(accumulated.type === 'asset' && !accumulated.monetary, 'invalid_account', `${accumulated.code} is not a non-monetary asset account`);
    const asset: FixedAsset = { ...input, charged: [] };
    this.assets.set(asset.id, asset);
    return asset;
  }

  get(id: string): FixedAsset {
    const asset = this.assets.get(id);
    if (asset === undefined) {
      throw new LedgerError('unknown_account', `unknown fixed asset ${id}`);
    }
    return asset;
  }

  /**
   * Posts one entry, dated the period's last day, charging every asset of the entity that is due in the
   * period and not yet charged for it. `null` when nothing is due.
   */
  depreciate(entityId: string, period: PeriodId): JournalEntry | null {
    const entity = this.entities.get(entityId);
    const lines: JournalLine[] = [];
    const charged: FixedAsset[] = [];
    for (const asset of [...this.assets.values()].filter((candidate) => candidate.entityId === entityId)) {
      if (asset.charged.includes(period) || compareIso(period, asset.startPeriod) < 0) {
        continue;
      }
      const row = depreciationSchedule(asset).find((candidate) => candidate.period === period);
      if (row === undefined || row.charge === 0) {
        continue;
      }
      const value = money(row.charge, entity.functionalCurrency);
      lines.push({ account: asset.expenseAccount, side: 'debit', amount: value, functional: value, memo: asset.id });
      lines.push({ account: asset.accumulatedAccount, side: 'credit', amount: value, functional: value, memo: asset.id });
      charged.push(asset);
    }
    if (lines.length === 0) {
      return null;
    }
    const entry = this.posting.postPrepared({
      entityId,
      date: lastDay(period),
      memo: `Depreciation ${period}`,
      reference: `DEP-${period}`,
      kind: 'depreciation',
      lines,
      reverses: null,
    });
    for (const asset of charged) {
      asset.charged.push(period);
    }
    return entry;
  }
}
