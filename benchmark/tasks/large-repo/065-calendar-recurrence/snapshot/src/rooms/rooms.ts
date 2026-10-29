import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';
import type { LocalDateTime } from '../time/local.js';
import { toInstant } from '../tz/convert.js';

export interface Room {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  readonly zone: string;
  readonly calendar: Calendar;
}

/** Meeting rooms, each with its own calendar; a booking must fit the room and not clash with another. */
export class Rooms {
  private readonly rooms = new Map<string, Room>();

  constructor(private readonly clock: Clock) {}

  add(id: string, name: string, capacity: number, zone: string): Room {
    if (this.rooms.has(id)) {
      throw new CalendarError('duplicate', `room ${id} already exists`);
    }
    const room: Room = { id, name, capacity, zone, calendar: new Calendar(`room-${id}`, name, zone, this.clock) };
    this.rooms.set(id, room);
    return room;
  }

  get(id: string): Room {
    const room = this.rooms.get(id);
    if (room === undefined) {
      throw new CalendarError('not_found', `no room ${id}`);
    }
    return room;
  }

  list(): Room[] {
    return [...this.rooms.values()];
  }

  /** Whether a room is free for a span of time. */
  isFree(id: string, start: number, end: number): boolean {
    return this.get(id).calendar.occurrences(start, end).length === 0;
  }

  /** Rooms that seat `people` and are free for the span, smallest first. */
  find(people: number, start: number, end: number): Room[] {
    return this.list()
      .filter((room) => room.capacity >= people && this.isFree(room.id, start, end))
      .sort((a, b) => a.capacity - b.capacity || a.id.localeCompare(b.id));
  }

  book(id: string, title: string, start: LocalDateTime, durationMinutes: number, people: number): CalendarEvent {
    const room = this.get(id);
    if (people > room.capacity) {
      throw new CalendarError('invalid_request', `${room.name} seats ${room.capacity}`);
    }
    const at = toInstant(start, room.zone);
    if (!this.isFree(id, at, at + durationMinutes * 60_000)) {
      throw new CalendarError('invalid_request', `${room.name} is taken then`);
    }
    return room.calendar.add({ title, start, durationMinutes, zone: room.zone });
  }
}
