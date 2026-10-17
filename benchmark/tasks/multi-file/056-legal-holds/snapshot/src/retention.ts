import { DAY } from './clock.js';
import { AuditError } from './errors.js';
import { CATEGORIES, isCategory, type AuditRecord, type Category } from './events.js';

export interface RetentionPolicy {
  readonly category: Category;
  /** Days a record is kept; null keeps it for good. */
  readonly keepDays: number | null;
}

export const DEFAULT_RETENTION: Readonly<Record<Category, number | null>> = {
  auth: 90,
  billing: null,
  admin: 365,
  data_access: 30,
};

/** How long each category is kept. */
export class RetentionPolicies {
  private readonly keepDays = new Map<Category, number | null>();

  constructor(overrides: Partial<Record<Category, number | null>> = {}) {
    for (const category of CATEGORIES) {
      this.keepDays.set(category, DEFAULT_RETENTION[category]);
    }
    for (const [category, keepDays] of Object.entries(overrides)) {
      this.set(category, keepDays ?? null);
    }
  }

  /** 1 to 3650 days, or null to keep a category for good. */
  set(category: string, keepDays: number | null): RetentionPolicy {
    if (!isCategory(category)) {
      throw new AuditError('invalid_policy', `there is no category '${category}'`);
    }
    if (keepDays !== null && (!Number.isInteger(keepDays) || keepDays < 1 || keepDays > 3650)) {
      throw new AuditError('invalid_policy', `${category} is kept 1 to 3650 days or for good, not ${String(keepDays)}`);
    }
    this.keepDays.set(category, keepDays);
    return { category, keepDays };
  }

  keepDaysOf(category: Category): number | null {
    return this.keepDays.get(category) ?? null;
  }

  list(): RetentionPolicy[] {
    return CATEGORIES.map((category) => ({ category, keepDays: this.keepDaysOf(category) }));
  }
}

/** Whether a record is as old as its category's retention at `now`. */
export function isExpired(record: AuditRecord, policies: RetentionPolicies, now: number): boolean {
  const keepDays = policies.keepDaysOf(record.category);
  return keepDays !== null && now - record.at >= keepDays * DAY;
}

/** `auth 90d, billing forever, admin 365d, data_access 30d`. */
export function describePolicies(policies: RetentionPolicies): string {
  return policies
    .list()
    .map(({ category, keepDays }) => `${category} ${keepDays === null ? 'forever' : `${String(keepDays)}d`}`)
    .join(', ');
}
