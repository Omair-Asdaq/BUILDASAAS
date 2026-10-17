/** Numbered ids with a prefix (`ev-1`, `ev-2`), restartable past the highest already used. */
export class Sequence {
  private last = 0;

  constructor(private readonly prefix: string) {}

  next(): string {
    this.last += 1;
    return `${this.prefix}-${this.last}`;
  }

  saw(id: string): void {
    const match = new RegExp(`^${this.prefix}-(\\d+)$`).exec(id);
    if (match !== null) {
      this.last = Math.max(this.last, Number(match[1]));
    }
  }
}

/** A globally unique id for iCalendar, made from parts that are unique here. */
export function makeUid(calendarId: string, eventId: string): string {
  return `${eventId}.${calendarId}@chronos`;
}
