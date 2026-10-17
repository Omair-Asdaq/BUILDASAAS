import { AuditError } from './errors.js';
import { isCategory, type AuditRecord, type Category } from './events.js';

export interface HoldCriteria {
  readonly tenant?: string;
  readonly subject?: string;
  readonly category?: Category;
  /** Records at or after this time. */
  readonly from?: number;
  /** Records at or before this time. */
  readonly to?: number;
}

export interface HoldInput extends HoldCriteria {
  readonly id: string;
  readonly reason: string;
  readonly by: string;
}

export interface Hold {
  readonly id: string;
  readonly reason: string;
  /** Only the criteria given. */
  readonly criteria: HoldCriteria;
  readonly placedBy: string;
  readonly placedAt: number;
  readonly releasedBy: string | null;
  readonly releasedAt: number | null;
}

const ID = /^[a-z][a-z0-9-]*$/;
const CRITERIA = ['tenant', 'subject', 'category', 'from', 'to'] as const;

/** Whether every criterion given matches the record. */
export function holdMatches(criteria: HoldCriteria, record: AuditRecord): boolean {
  return (
    (criteria.tenant === undefined || record.tenant === criteria.tenant) &&
    (criteria.subject === undefined || record.subject === criteria.subject) &&
    (criteria.category === undefined || record.category === criteria.category) &&
    (criteria.from === undefined || record.at >= criteria.from) &&
    (criteria.to === undefined || record.at <= criteria.to)
  );
}

/** Legal holds: placed, released, never deleted. */
export class HoldRegistry {
  private readonly holds = new Map<string, Hold>();

  place(input: HoldInput, at: number): Hold {
    if (!ID.test(input.id)) {
      throw new AuditError('invalid_hold', `a hold needs an id like litigation-acme, not '${input.id}'`);
    }
    if (input.reason.trim() === '') {
      throw new AuditError('invalid_hold', `hold ${input.id} needs a reason`);
    }
    const criteria = Object.fromEntries(
      CRITERIA.filter((key) => input[key] !== undefined).map((key) => [key, input[key]]),
    ) as HoldCriteria;
    if (Object.keys(criteria).length === 0) {
      throw new AuditError('invalid_hold', `hold ${input.id} needs a tenant, subject, category, from or to`);
    }
    if (criteria.category !== undefined && !isCategory(criteria.category)) {
      throw new AuditError('invalid_hold', `there is no category '${String(criteria.category)}'`);
    }
    if (criteria.from !== undefined && criteria.to !== undefined && criteria.from > criteria.to) {
      throw new AuditError('invalid_hold', `hold ${input.id} starts after it ends`);
    }
    if (this.holds.has(input.id)) {
      throw new AuditError('duplicate_hold', `there is already a hold ${input.id}`);
    }
    const hold: Hold = {
      id: input.id,
      reason: input.reason,
      criteria,
      placedBy: input.by,
      placedAt: at,
      releasedBy: null,
      releasedAt: null,
    };
    this.holds.set(hold.id, hold);
    return hold;
  }

  release(id: string, by: string, at: number): Hold {
    const hold = this.holds.get(id);
    if (hold === undefined) {
      throw new AuditError('unknown_hold', `there is no hold ${id}`);
    }
    if (hold.releasedAt !== null) {
      throw new AuditError('hold_released', `hold ${id} was released already`);
    }
    const released: Hold = { ...hold, releasedBy: by, releasedAt: at };
    this.holds.set(id, released);
    return released;
  }

  /** Every hold, in the order placed. */
  list(): Hold[] {
    return [...this.holds.values()];
  }

  /** The ids of the active holds that match a record, sorted. */
  matching(record: AuditRecord): string[] {
    return this.list()
      .filter((hold) => hold.releasedAt === null && holdMatches(hold.criteria, record))
      .map((hold) => hold.id)
      .sort();
  }
}
