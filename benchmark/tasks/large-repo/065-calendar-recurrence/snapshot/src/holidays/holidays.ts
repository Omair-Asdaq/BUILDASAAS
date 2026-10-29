import { CalendarError } from '../errors.js';
import { addDays, civilFromDays, compareDates, dayOfWeek, daysFromCivil, formatDate, nthWeekdayOfMonth } from '../time/civil.js';
import type { LocalDate } from '../time/civil.js';

export type HolidayRule =
  | { readonly name: string; readonly kind: 'fixed'; readonly month: number; readonly day: number; readonly observed?: boolean }
  | { readonly name: string; readonly kind: 'nth'; readonly month: number; readonly weekday: number; readonly n: number }
  | { readonly name: string; readonly kind: 'easter'; readonly offset: number };

/** Easter Sunday (Gregorian), by the anonymous algorithm. */
export function easterSunday(year: number): LocalDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { year, month, day };
}

export const REGIONS: Readonly<Record<string, readonly HolidayRule[]>> = {
  US: [
    { name: "New Year's Day", kind: 'fixed', month: 1, day: 1, observed: true },
    { name: 'Martin Luther King Jr. Day', kind: 'nth', month: 1, weekday: 1, n: 3 },
    { name: 'Memorial Day', kind: 'nth', month: 5, weekday: 1, n: -1 },
    { name: 'Independence Day', kind: 'fixed', month: 7, day: 4, observed: true },
    { name: 'Labor Day', kind: 'nth', month: 9, weekday: 1, n: 1 },
    { name: 'Thanksgiving', kind: 'nth', month: 11, weekday: 4, n: 4 },
    { name: 'Christmas Day', kind: 'fixed', month: 12, day: 25, observed: true },
  ],
  UK: [
    { name: "New Year's Day", kind: 'fixed', month: 1, day: 1, observed: true },
    { name: 'Good Friday', kind: 'easter', offset: -2 },
    { name: 'Easter Monday', kind: 'easter', offset: 1 },
    { name: 'Early May bank holiday', kind: 'nth', month: 5, weekday: 1, n: 1 },
    { name: 'Spring bank holiday', kind: 'nth', month: 5, weekday: 1, n: -1 },
    { name: 'Summer bank holiday', kind: 'nth', month: 8, weekday: 1, n: -1 },
    { name: 'Christmas Day', kind: 'fixed', month: 12, day: 25, observed: true },
  ],
  DE: [
    { name: 'Neujahr', kind: 'fixed', month: 1, day: 1 },
    { name: 'Karfreitag', kind: 'easter', offset: -2 },
    { name: 'Ostermontag', kind: 'easter', offset: 1 },
    { name: 'Tag der Arbeit', kind: 'fixed', month: 5, day: 1 },
    { name: 'Christi Himmelfahrt', kind: 'easter', offset: 39 },
    { name: 'Tag der Deutschen Einheit', kind: 'fixed', month: 10, day: 3 },
    { name: '1. Weihnachtstag', kind: 'fixed', month: 12, day: 25 },
  ],
};

/** A fixed holiday on a weekend is observed on the nearest weekday: Saturday → Friday, Sunday → Monday. */
function observedDate(date: LocalDate): LocalDate {
  const weekday = dayOfWeek(date);
  return weekday === 6 ? addDays(date, -1) : weekday === 0 ? addDays(date, 1) : date;
}

function dateOfRule(rule: HolidayRule, year: number): LocalDate | null {
  switch (rule.kind) {
    case 'fixed':
      return rule.observed ? observedDate({ year, month: rule.month, day: rule.day }) : { year, month: rule.month, day: rule.day };
    case 'nth':
      return nthWeekdayOfMonth(year, rule.month, rule.weekday, rule.n);
    case 'easter': {
      const easter = easterSunday(year);
      return civilFromDays(daysFromCivil(easter.year, easter.month, easter.day) + rule.offset);
    }
  }
}

/** A region's holidays in a year, by date. */
export function holidays(region: string, year: number): { date: string; name: string }[] {
  const rules = REGIONS[region];
  if (rules === undefined) {
    throw new CalendarError('invalid_request', `no holidays known for region ${region}`);
  }
  return rules
    .map((rule) => ({ rule, date: dateOfRule(rule, year) }))
    .filter((entry): entry is { rule: HolidayRule; date: LocalDate } => entry.date !== null)
    .sort((a, b) => compareDates(a.date, b.date))
    .map(({ rule, date }) => ({ date: formatDate(date), name: rule.name }));
}

export function isHoliday(region: string, date: LocalDate): string | null {
  return holidays(region, date.year).find((holiday) => holiday.date === formatDate(date))?.name ?? null;
}
