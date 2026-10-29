import { DAY_MS, MINUTE_MS, daysFromCivil, daysInMonth, dayOfWeek, nthWeekdayOfMonth } from '../time/civil.js';

/** When a DST change happens in a year: a weekday of a month, at a time of day on some clock. */
export interface TransitionRule {
  readonly month: number;
  /** 1 to 4, or `last`. */
  readonly week: 1 | 2 | 3 | 4 | 'last';
  /** 0 Sunday … 6 Saturday. */
  readonly weekday: number;
  /** Minutes after midnight. */
  readonly minutes: number;
  /** Which clock `minutes` is read on: UTC, standard time, or the wall clock just before the change. */
  readonly clock: 'utc' | 'standard' | 'wall';
}

export interface DstRule {
  readonly start: TransitionRule;
  readonly end: TransitionRule;
  /** How far clocks go forward, in minutes. */
  readonly saveMinutes: number;
}

/** The day a transition falls on in a year. */
export function transitionDay(rule: TransitionRule, year: number): number {
  const date =
    rule.week === 'last'
      ? nthWeekdayOfMonth(year, rule.month, rule.weekday, -1)
      : nthWeekdayOfMonth(year, rule.month, rule.weekday, rule.week);
  if (date === null) {
    // Cannot happen for weeks 1 to 4, but keep the day inside the month whatever the rule says.
    return daysFromCivil(year, rule.month, daysInMonth(year, rule.month));
  }
  return daysFromCivil(date.year, date.month, date.day);
}

/** The instant of a transition in `year`, given the zone's standard offset and the offset in force just before. */
export function transitionInstant(rule: TransitionRule, year: number, standardMinutes: number, beforeMinutes: number): number {
  const naive = transitionDay(rule, year) * DAY_MS + rule.minutes * MINUTE_MS;
  switch (rule.clock) {
    case 'utc':
      return naive;
    case 'standard':
      return naive - standardMinutes * MINUTE_MS;
    case 'wall':
      return naive - beforeMinutes * MINUTE_MS;
  }
}

/** United States and Canada: second Sunday of March to first Sunday of November, at 02:00 local. */
export const US_RULE: DstRule = {
  start: { month: 3, week: 2, weekday: 0, minutes: 120, clock: 'wall' },
  end: { month: 11, week: 1, weekday: 0, minutes: 120, clock: 'wall' },
  saveMinutes: 60,
};

/** European Union and the UK: last Sunday of March to last Sunday of October, at 01:00 UTC. */
export const EU_RULE: DstRule = {
  start: { month: 3, week: 'last', weekday: 0, minutes: 60, clock: 'utc' },
  end: { month: 10, week: 'last', weekday: 0, minutes: 60, clock: 'utc' },
  saveMinutes: 60,
};

/** South-eastern Australia: first Sunday of October (02:00 standard) to first Sunday of April (03:00 daylight). */
export const AU_RULE: DstRule = {
  start: { month: 10, week: 1, weekday: 0, minutes: 120, clock: 'wall' },
  end: { month: 4, week: 1, weekday: 0, minutes: 180, clock: 'wall' },
  saveMinutes: 60,
};

/** New Zealand: last Sunday of September (02:00 standard) to first Sunday of April (03:00 daylight). */
export const NZ_RULE: DstRule = {
  start: { month: 9, week: 'last', weekday: 0, minutes: 120, clock: 'wall' },
  end: { month: 4, week: 1, weekday: 0, minutes: 180, clock: 'wall' },
  saveMinutes: 60,
};

/** Whether DST runs over the new year (the southern hemisphere). */
export function southern(rule: DstRule): boolean {
  return rule.start.month > rule.end.month;
}

export function weekdayName(weekday: number): string {
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekday] ?? '?';
}

/** The rule in words: "second Sunday of March 02:00 wall". */
export function describeTransition(rule: TransitionRule): string {
  const ordinal = rule.week === 'last' ? 'last' : ['first', 'second', 'third', 'fourth'][rule.week - 1];
  const month = new Date(Date.UTC(2000, rule.month - 1, 1)).toLocaleString('en', { month: 'long', timeZone: 'UTC' });
  const time = `${String(Math.floor(rule.minutes / 60)).padStart(2, '0')}:${String(rule.minutes % 60).padStart(2, '0')}`;
  return `${ordinal} ${weekdayName(rule.weekday)} of ${month} ${time} ${rule.clock}`;
}

export { dayOfWeek };
