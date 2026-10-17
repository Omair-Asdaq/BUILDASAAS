import { CalendarError } from '../errors.js';
import { checkEmail } from '../model/event.js';
import { workingIntervals } from '../schedule/availability.js';
import type { WorkingHours } from '../schedule/availability.js';
import { formatLocal } from '../time/local.js';
import { toLocal } from '../tz/convert.js';
import { getZone } from '../tz/zones.js';

export interface Person {
  readonly email: string;
  readonly name: string;
  readonly zone: string;
  readonly hours: WorkingHours;
}

/** The people chronos schedules for: where they are and when they work. */
export class Directory {
  private readonly people = new Map<string, Person>();

  add(person: { email: string; name: string; zone: string; hours?: WorkingHours }): Person {
    const email = checkEmail(person.email);
    getZone(person.zone);
    if (this.people.has(email)) {
      throw new CalendarError('duplicate', `${email} is already in the directory`);
    }
    const day = { start: '09:00', end: '17:00' };
    const entry: Person = { email, name: person.name, zone: person.zone, hours: person.hours ?? { zone: person.zone, days: { 1: day, 2: day, 3: day, 4: day, 5: day } } };
    this.people.set(email, entry);
    return entry;
  }

  get(email: string): Person {
    const person = this.people.get(email.toLowerCase());
    if (person === undefined) {
      throw new CalendarError('not_found', `${email} is not in the directory`);
    }
    return person;
  }

  list(): Person[] {
    return [...this.people.values()].sort((a, b) => a.email.localeCompare(b.email));
  }

  /** Someone's wall-clock time at an instant: `2024-03-10T09:30`. */
  localTimeOf(email: string, instant: number): string {
    return formatLocal(toLocal(instant, this.get(email).zone));
  }

  /** Whether someone is inside their working hours at an instant. */
  isWorking(email: string, instant: number): boolean {
    const person = this.get(email);
    return workingIntervals(person.hours, instant, instant + 1).length > 0;
  }

  whoIsWorking(instant: number): string[] {
    return this.list()
      .filter((person) => this.isWorking(person.email, instant))
      .map((person) => person.email);
  }
}
