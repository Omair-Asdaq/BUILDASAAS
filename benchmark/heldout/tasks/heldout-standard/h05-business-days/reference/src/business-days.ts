// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const DAY_MS = 86_400_000;

function parse(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) {
    throw new RangeError(`not a YYYY-MM-DD date: "${date}"`);
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const time = Date.UTC(year, month - 1, day);
  const parsed = new Date(time);
  if (parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new RangeError(`not a calendar date: "${date}"`);
  }
  return time;
}

function format(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function isWeekend(time: number): boolean {
  const day = new Date(time).getUTCDay();
  return day === 0 || day === 6;
}

/** The date `days` business days after (or, for a negative count, before) `date`. */
export function addBusinessDays(date: string, days: number, holidays: readonly string[] = []): string {
  if (!Number.isInteger(days)) {
    throw new RangeError(`days must be an integer (got ${String(days)})`);
  }
  let time = parse(date);
  const closed = new Set(holidays);
  const step = days < 0 ? -DAY_MS : DAY_MS;
  let counted = 0;
  while (counted < Math.abs(days)) {
    time += step;
    if (!isWeekend(time) && !closed.has(format(time))) {
      counted += 1;
    }
  }
  return format(time);
}
