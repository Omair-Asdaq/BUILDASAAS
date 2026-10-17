import { CalendarError } from '../errors.js';
import type { CalendarSet } from '../model/calendar-set.js';
import type { EventInput } from '../model/event.js';
import { formatInstant, parseInstant } from '../tz/convert.js';

export interface Request {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface Response {
  readonly status: number;
  readonly body: unknown;
}

const STATUS: Readonly<Record<string, number>> = { not_found: 404, duplicate: 409 };

/** A small HTTP API over a calendar set: occurrences in a window, adding and removing events. */
export function handle(calendars: CalendarSet, request: Request): Response {
  try {
    const occurrencesMatch = /^\/calendars\/([^/]+)\/occurrences$/.exec(request.path);
    if (request.method === 'GET' && occurrencesMatch !== null) {
      const calendar = calendars.get(decodeURIComponent(occurrencesMatch[1] ?? ''));
      const from = parseInstant(request.query?.from ?? '');
      const to = parseInstant(request.query?.to ?? '');
      const zone = request.query?.zone ?? calendar.defaultZone;
      return {
        status: 200,
        body: calendar.occurrences(from, to).map((occurrence) => ({ ...occurrence, start: formatInstant(occurrence.start, zone), end: formatInstant(occurrence.end, zone) })),
      };
    }
    const eventsMatch = /^\/calendars\/([^/]+)\/events$/.exec(request.path);
    if (request.method === 'POST' && eventsMatch !== null) {
      const calendar = calendars.get(decodeURIComponent(eventsMatch[1] ?? ''));
      return { status: 201, body: calendar.add(request.body as EventInput) };
    }
    const eventMatch = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(request.path);
    if (request.method === 'DELETE' && eventMatch !== null) {
      calendars.get(decodeURIComponent(eventMatch[1] ?? '')).remove(decodeURIComponent(eventMatch[2] ?? ''));
      return { status: 204, body: null };
    }
    return { status: 404, body: { error: { code: 'no_route', message: `no route for ${request.method} ${request.path}` } } };
  } catch (error) {
    if (error instanceof CalendarError) {
      return { status: STATUS[error.code] ?? 400, body: { error: { code: error.code, message: error.message } } };
    }
    throw error;
  }
}
