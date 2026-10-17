import { WorkflowError } from '../errors.js';

/** A parsed cron expression: minute, hour, day of month, month, day of week (0 = Sunday), in UTC. */
export interface CronSchedule {
  readonly text: string;
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly days: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly weekdays: ReadonlySet<number>;
  /** Whether day of month and day of week were both restricted: then either may match, as cron does. */
  readonly eitherDay: boolean;
}

const FIELDS: readonly { name: string; min: number; max: number }[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day of month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day of week', min: 0, max: 6 },
];

function invalid(text: string, message: string): never {
  throw new WorkflowError('invalid_definition', `cron '${text}': ${message}`);
}

/** One field: `*`, `5`, `1-5`, `*\/15`, `10-50/10`, or a comma list of those. */
function parseField(text: string, field: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const part of field.split(',')) {
    const [range = '', stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) {
      invalid(text, `bad step in '${part}'`);
    }
    let low = min;
    let high = max;
    if (range !== '*') {
      const [lowText = '', highText] = range.split('-');
      low = Number(lowText);
      high = highText === undefined ? (stepText === undefined ? low : max) : Number(highText);
    }
    if (!Number.isInteger(low) || !Number.isInteger(high) || low < min || high > max || low > high) {
      invalid(text, `'${part}' is outside ${min}-${max}`);
    }
    for (let value = low; value <= high; value += step) {
      values.add(value);
    }
  }
  return values;
}

export function parseCron(text: string): CronSchedule {
  const fields = text.trim().split(/\s+/);
  if (fields.length !== 5) {
    invalid(text, 'a cron expression has five fields');
  }
  const [minutes, hours, days, months, weekdays] = fields.map((field, index) => {
    const spec = FIELDS[index] as { name: string; min: number; max: number };
    return parseField(text, field, spec.min, spec.max);
  }) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
  return { text, minutes, hours, days, months, weekdays, eitherDay: fields[2] !== '*' && fields[4] !== '*' };
}

export function matches(schedule: CronSchedule, time: number): boolean {
  const date = new Date(time);
  const dayOk = schedule.days.has(date.getUTCDate());
  const weekdayOk = schedule.weekdays.has(date.getUTCDay());
  return (
    schedule.minutes.has(date.getUTCMinutes()) &&
    schedule.hours.has(date.getUTCHours()) &&
    schedule.months.has(date.getUTCMonth() + 1) &&
    (schedule.eitherDay ? dayOk || weekdayOk : dayOk && weekdayOk)
  );
}

/** The first whole minute strictly after `after` that the schedule matches, looking at most a year ahead. */
export function nextFire(schedule: CronSchedule, after: number): number {
  const minute = 60_000;
  let time = Math.floor(after / minute) * minute + minute;
  const limit = after + 366 * 24 * 60 * minute;
  while (time <= limit) {
    if (matches(schedule, time)) {
      return time;
    }
    time += minute;
  }
  throw new WorkflowError('invalid_definition', `cron '${schedule.text}' never fires within a year`);
}
