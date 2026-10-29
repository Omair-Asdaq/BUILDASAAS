import { StockError } from '../errors.js';
import { checkDate } from '../util/dates.js';

export interface Appointment {
  readonly id: number;
  readonly warehouse: string;
  readonly door: number;
  readonly date: string;
  /** Minutes after midnight. */
  readonly start: number;
  readonly minutes: number;
  readonly carrier: string;
  readonly kind: 'inbound' | 'outbound';
}

function minutes(time: string): number {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (match === null) {
    throw new StockError('invalid_input', `'${time}' is not HH:MM`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function formatTime(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

/** Dock doors per warehouse and the appointments booked on them. */
export class DockSchedule {
  private readonly appointments: Appointment[] = [];
  private counter = 0;

  constructor(private readonly doors: Readonly<Record<string, number>>) {}

  private overlaps(a: { start: number; minutes: number }, b: { start: number; minutes: number }): boolean {
    return a.start < b.start + b.minutes && b.start < a.start + a.minutes;
  }

  /** Books the first free door (or the one asked for) for a slot. */
  book(input: { warehouse: string; date: string; time: string; minutes: number; carrier: string; kind: 'inbound' | 'outbound'; door?: number }): Appointment {
    const doors = this.doors[input.warehouse];
    if (doors === undefined) {
      throw new StockError('unknown_warehouse', `no dock doors at ${input.warehouse}`);
    }
    const slot = { start: minutes(input.time), minutes: input.minutes };
    if (!Number.isInteger(input.minutes) || input.minutes <= 0 || slot.start + slot.minutes > 24 * 60) {
      throw new StockError('invalid_input', 'an appointment lasts a positive number of minutes within the day');
    }
    const date = checkDate(input.date);
    const candidates = input.door === undefined ? Array.from({ length: doors }, (_, index) => index + 1) : [input.door];
    const door = candidates.find((candidate) => candidate >= 1 && candidate <= doors && !this.appointments.some((other) => other.warehouse === input.warehouse && other.date === date && other.door === candidate && this.overlaps(other, slot)));
    if (door === undefined) {
      throw new StockError('invalid_state', `no door free at ${input.warehouse} on ${date} at ${input.time}`);
    }
    this.counter += 1;
    const appointment: Appointment = { id: this.counter, warehouse: input.warehouse, door, date, start: slot.start, minutes: slot.minutes, carrier: input.carrier, kind: input.kind };
    this.appointments.push(appointment);
    return appointment;
  }

  cancel(id: number): void {
    const index = this.appointments.findIndex((appointment) => appointment.id === id);
    if (index < 0) {
      throw new StockError('invalid_input', `no appointment ${id}`);
    }
    this.appointments.splice(index, 1);
  }

  day(warehouse: string, date: string): Appointment[] {
    return this.appointments.filter((appointment) => appointment.warehouse === warehouse && appointment.date === date).sort((a, b) => a.start - b.start || a.door - b.door);
  }

  /** Start times (every `step` minutes between `open` and `close`) at which some door is free for `length` minutes. */
  freeSlots(warehouse: string, date: string, length: number, open = '06:00', close = '22:00', step = 30): string[] {
    const doors = this.doors[warehouse] ?? 0;
    const out: string[] = [];
    for (let start = minutes(open); start + length <= minutes(close); start += step) {
      const busy = new Set(this.day(warehouse, date).filter((appointment) => this.overlaps(appointment, { start, minutes: length })).map((appointment) => appointment.door));
      if (busy.size < doors) {
        out.push(formatTime(start));
      }
    }
    return out;
  }
}
