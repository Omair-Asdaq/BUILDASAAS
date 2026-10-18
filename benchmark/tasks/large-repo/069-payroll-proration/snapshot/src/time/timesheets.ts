import { PayError } from '../errors.js';
import { checkDate, compareDates, weekStart } from '../util/dates.js';

export interface TimeEntry {
  readonly employee: string;
  readonly date: string;
  readonly hours: number;
  /** `overtime` hours are paid at time and a half whatever the week's total. */
  readonly kind: 'regular' | 'overtime';
}

export const WEEKLY_OVERTIME_THRESHOLD = 40;

/** Hours worked, by employee and day. */
export class Timesheets {
  private readonly entries: TimeEntry[] = [];

  add(input: { employee: string; date: string; hours: number; kind?: 'regular' | 'overtime' }): TimeEntry {
    const date = checkDate(input.date);
    if (typeof input.hours !== 'number' || input.hours <= 0 || input.hours > 24 || Math.round(input.hours * 4) !== input.hours * 4) {
      throw new PayError('invalid_input', `hours are logged in quarters of an hour, up to 24 a day, not ${input.hours}`);
    }
    const sameDay = this.entries.filter((entry) => entry.employee === input.employee && entry.date === date).reduce((total, entry) => total + entry.hours, 0);
    if (sameDay + input.hours > 24) {
      throw new PayError('invalid_input', `${input.employee} cannot log more than 24 hours on ${date}`);
    }
    const entry: TimeEntry = { employee: input.employee, date, hours: input.hours, kind: input.kind ?? 'regular' };
    this.entries.push(entry);
    return entry;
  }

  all(): TimeEntry[] {
    return [...this.entries];
  }

  /** An employee's entries from `from` to `to`, by date. */
  between(employee: string, from: string, to: string): TimeEntry[] {
    return this.entries
      .filter((entry) => entry.employee === employee && compareDates(entry.date, from) >= 0 && compareDates(entry.date, to) <= 0)
      .sort((a, b) => compareDates(a.date, b.date));
  }

  /**
   * Regular and overtime hours from `from` to `to`: within each Monday-to-Sunday week (counting only the
   * days in the range), regular hours past 40 become overtime; overtime entries stay overtime.
   */
  hours(employee: string, from: string, to: string): { regular: number; overtime: number } {
    const weeks = new Map<string, { regular: number; overtime: number }>();
    for (const entry of this.between(employee, from, to)) {
      const week = weeks.get(weekStart(entry.date)) ?? { regular: 0, overtime: 0 };
      if (entry.kind === 'overtime') {
        week.overtime += entry.hours;
      } else {
        week.regular += entry.hours;
      }
      weeks.set(weekStart(entry.date), week);
    }
    let regular = 0;
    let overtime = 0;
    for (const week of weeks.values()) {
      const extra = Math.max(0, week.regular - WEEKLY_OVERTIME_THRESHOLD);
      regular += week.regular - extra;
      overtime += week.overtime + extra;
    }
    return { regular, overtime };
  }
}
