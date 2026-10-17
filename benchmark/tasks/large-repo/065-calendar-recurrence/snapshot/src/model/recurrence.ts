import { CalendarError } from '../errors.js';
import { WEEKDAYS } from '../time/civil.js';

export type Frequency = 'DAILY' | 'WEEKLY';

/** How an event repeats. */
export interface RecurrenceRule {
  readonly freq: Frequency;
  readonly interval: number;
  /** How many occurrences in all; `null` when the rule does not count. */
  readonly count: number | null;
  /** The last instant an occurrence may start at; `null` when the rule has no end date. */
  readonly until: number | null;
  /** Weekdays (0 Sunday … 6 Saturday) a weekly rule repeats on; empty for the start's weekday. */
  readonly byDay: readonly number[];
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

/** Reads a rule such as `FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10`. */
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
    if (parts.has(name.toUpperCase())) {
      fail(text, `${name} appears twice`);
    }
    parts.set(name.toUpperCase(), value.toUpperCase());
  }
  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY') {
    fail(text, `FREQ must be DAILY or WEEKLY`);
  }
  for (const name of parts.keys()) {
    if (!['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY'].includes(name)) {
      fail(text, `${name} is not supported`);
    }
  }
  if (parts.has('COUNT') && parts.has('UNTIL')) {
    fail(text, 'a rule has COUNT or UNTIL, not both');
  }
  const byDay = (parts.get('BYDAY') ?? '')
    .split(',')
    .filter((code) => code !== '')
    .map((code) => {
      const index = (WEEKDAYS as readonly string[]).indexOf(code);
      if (index === -1) {
        fail(text, `'${code}' is not a weekday`);
      }
      return index;
    });
  if (byDay.length > 0 && freq !== 'WEEKLY') {
    fail(text, 'BYDAY is only understood for WEEKLY rules');
  }
  return {
    freq,
    interval: parts.has('INTERVAL') ? positiveInteger(text, 'INTERVAL', parts.get('INTERVAL') as string) : 1,
    count: parts.has('COUNT') ? positiveInteger(text, 'COUNT', parts.get('COUNT') as string) : null,
    until: parts.has('UNTIL') ? parseUntil(parts.get('UNTIL') as string, text) : null,
    byDay,
  };
}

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
  if (rule.byDay.length > 0) {
    parts.push(`BYDAY=${rule.byDay.map((day) => WEEKDAYS[day]).join(',')}`);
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

/** The rule in words, for the agenda: "every 2 weeks on Monday, Wednesday, 10 times". */
export function describeRule(rule: RecurrenceRule): string {
  const unit = rule.freq === 'DAILY' ? 'day' : 'week';
  const every = rule.interval === 1 ? `every ${unit}` : `every ${rule.interval} ${unit}s`;
  const days = rule.byDay.length === 0 ? '' : ` on ${rule.byDay.map((day) => ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day]).join(', ')}`;
  const end = rule.count !== null ? `, ${rule.count} times` : rule.until !== null ? `, until ${new Date(rule.until).toISOString().slice(0, 10)}` : '';
  return `${every}${days}${end}`;
}
