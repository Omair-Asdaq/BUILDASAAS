import { CalendarError } from '../errors.js';
import { WEEKDAYS } from '../time/civil.js';

export type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export const FREQUENCIES: readonly Frequency[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];

/** A weekday, with an ordinal picking one of them in the month or year (`2TU`, `-1FR`), or `null` for every one. */
export interface WeekdayNum {
  readonly weekday: number;
  readonly ordinal: number | null;
}

/** How an event repeats, after RFC 5545. */
export interface RecurrenceRule {
  readonly freq: Frequency;
  readonly interval: number;
  /** How many occurrences in all, the start included; `null` when the rule does not count. */
  readonly count: number | null;
  /** The last instant an occurrence may start at; `null` when the rule has no end date. */
  readonly until: number | null;
  readonly byMonth: readonly number[];
  readonly byMonthDay: readonly number[];
  readonly byDay: readonly WeekdayNum[];
  readonly bySetPos: readonly number[];
  /** The day weeks start on (0 Sunday … 6 Saturday); Monday unless set. */
  readonly wkst: number;
}

function fail(text: string, message: string): never {
  throw new CalendarError('invalid_rule', `'${text}': ${message}`);
}

/** `20240310T120000Z` to an instant. */
export function parseUntil(value: string, text = value): number {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (match === null) {
    fail(text, `UNTIL must be YYYYMMDDTHHMMSSZ, not ${value}`);
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
}

export function formatUntil(instant: number): string {
  return new Date(instant).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function positiveInteger(text: string, name: string, value: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    fail(text, `${name} must be a whole number of at least 1`);
  }
  return Number(value);
}

/** A comma-separated list of whole numbers, each passing `valid`. */
function numbers(text: string, name: string, value: string, valid: (n: number) => boolean): number[] {
  return value.split(',').map((item) => {
    if (!/^[+-]?\d+$/.test(item) || !valid(Number(item))) {
      fail(text, `${item} is not a valid ${name} value`);
    }
    return Number(item);
  });
}

function weekday(text: string, code: string): number {
  const index = (WEEKDAYS as readonly string[]).indexOf(code);
  if (index === -1) {
    fail(text, `'${code}' is not a weekday`);
  }
  return index;
}

const PARTS = ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYMONTH', 'BYMONTHDAY', 'BYDAY', 'BYSETPOS', 'WKST'];

/** Reads a rule such as `FREQ=MONTHLY;BYDAY=2TU;COUNT=6`. */
export function parseRule(text: string): RecurrenceRule {
  const parts = new Map<string, string>();
  for (const part of text.trim().replace(/^RRULE:/i, '').split(';')) {
    if (part === '') {
      continue;
    }
    const [name, value, ...rest] = part.split('=');
    if (name === undefined || value === undefined || rest.length > 0 || value === '') {
      fail(text, `'${part}' is not NAME=VALUE`);
    }
    const key = name.toUpperCase();
    if (parts.has(key)) {
      fail(text, `${name} appears twice`);
    }
    if (!PARTS.includes(key)) {
      fail(text, `${name} is not supported`);
    }
    parts.set(key, value.toUpperCase());
  }
  const freq = parts.get('FREQ') as Frequency | undefined;
  if (freq === undefined || !FREQUENCIES.includes(freq)) {
    fail(text, 'FREQ must be DAILY, WEEKLY, MONTHLY or YEARLY');
  }
  if (parts.has('COUNT') && parts.has('UNTIL')) {
    fail(text, 'a rule has COUNT or UNTIL, not both');
  }
  const byMonthDay = parts.has('BYMONTHDAY') ? numbers(text, 'BYMONTHDAY', parts.get('BYMONTHDAY') as string, (n) => n !== 0 && Math.abs(n) <= 31) : [];
  if (byMonthDay.length > 0 && freq === 'WEEKLY') {
    fail(text, 'BYMONTHDAY does not go with WEEKLY');
  }
  const byDay = (parts.get('BYDAY') ?? '')
    .split(',')
    .filter((item) => item !== '')
    .map((item): WeekdayNum => {
      const match = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(item);
      if (match === null) {
        fail(text, `'${item}' is not a weekday`);
      }
      const day = weekday(text, match[2] as string);
      if (match[1] === undefined) {
        return { weekday: day, ordinal: null };
      }
      const ordinal = Number(match[1]);
      const limit = freq === 'MONTHLY' ? 5 : freq === 'YEARLY' ? 53 : 0;
      if (limit === 0) {
        fail(text, `an ordinal (${item}) only goes with MONTHLY or YEARLY`);
      }
      if (ordinal === 0 || Math.abs(ordinal) > limit) {
        fail(text, `${item}: the ordinal must be 1 to ${limit} or -1 to -${limit}`);
      }
      return { weekday: day, ordinal };
    });
  return {
    freq,
    interval: parts.has('INTERVAL') ? positiveInteger(text, 'INTERVAL', parts.get('INTERVAL') as string) : 1,
    count: parts.has('COUNT') ? positiveInteger(text, 'COUNT', parts.get('COUNT') as string) : null,
    until: parts.has('UNTIL') ? parseUntil(parts.get('UNTIL') as string, text) : null,
    byMonth: parts.has('BYMONTH') ? numbers(text, 'BYMONTH', parts.get('BYMONTH') as string, (n) => n >= 1 && n <= 12) : [],
    byMonthDay,
    byDay,
    bySetPos: parts.has('BYSETPOS') ? numbers(text, 'BYSETPOS', parts.get('BYSETPOS') as string, (n) => n !== 0 && Math.abs(n) <= 366) : [],
    wkst: parts.has('WKST') ? weekday(text, parts.get('WKST') as string) : 1,
  };
}

export function formatWeekdayNum(day: WeekdayNum): string {
  return `${day.ordinal === null ? '' : day.ordinal}${WEEKDAYS[day.weekday]}`;
}

/** FREQ;INTERVAL;COUNT|UNTIL;BYMONTH;BYMONTHDAY;BYDAY;BYSETPOS;WKST, leaving out defaults and empty parts. */
export function formatRule(rule: RecurrenceRule): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) {
    parts.push(`INTERVAL=${rule.interval}`);
  }
  if (rule.count !== null) {
    parts.push(`COUNT=${rule.count}`);
  }
  if (rule.until !== null) {
    parts.push(`UNTIL=${formatUntil(rule.until)}`);
  }
  if (rule.byMonth.length > 0) {
    parts.push(`BYMONTH=${rule.byMonth.join(',')}`);
  }
  if (rule.byMonthDay.length > 0) {
    parts.push(`BYMONTHDAY=${rule.byMonthDay.join(',')}`);
  }
  if (rule.byDay.length > 0) {
    parts.push(`BYDAY=${rule.byDay.map(formatWeekdayNum).join(',')}`);
  }
  if (rule.bySetPos.length > 0) {
    parts.push(`BYSETPOS=${rule.bySetPos.join(',')}`);
  }
  if (rule.wkst !== 1) {
    parts.push(`WKST=${WEEKDAYS[rule.wkst]}`);
  }
  return parts.join(';');
}

/** A rule given as text or already parsed. */
export function toRule(rule: string | RecurrenceRule | null | undefined): RecurrenceRule | null {
  if (rule === null || rule === undefined || rule === '') {
    return null;
  }
  return typeof rule === 'string' ? parseRule(rule) : parseRule(formatRule(rule));
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINALS: Readonly<Record<number, string>> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', [-1]: 'last', [-2]: 'second to last' };

/** The rule in words, for the agenda: "every month on the second Tuesday, 6 times". */
export function describeRule(rule: RecurrenceRule): string {
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[rule.freq];
  const every = rule.interval === 1 ? `every ${unit}` : `every ${rule.interval} ${unit}s`;
  const daysText = rule.byDay.map((day) => (day.ordinal === null ? DAY_NAMES[day.weekday] : `the ${ORDINALS[day.ordinal] ?? `${day.ordinal}th`} ${DAY_NAMES[day.weekday]}`)).join(', ');
  const monthDays = rule.byMonthDay.length === 0 ? '' : ` on day ${rule.byMonthDay.join(', ')}`;
  const on = daysText === '' ? '' : ` on ${daysText}`;
  const end = rule.count !== null ? `, ${rule.count} times` : rule.until !== null ? `, until ${new Date(rule.until).toISOString().slice(0, 10)}` : '';
  return `${every}${monthDays}${on}${end}`;
}
