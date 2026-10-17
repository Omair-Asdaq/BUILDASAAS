// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { ManualClock } from '../snapshot/src/clock.js';
import { BookingError } from '../snapshot/src/errors.js';
import type { Rule } from '../snapshot/src/recurrence.js';
import { BookingService } from '../snapshot/src/service.js';
import { at, formatTime } from '../snapshot/src/time.js';

const T0 = at('2026-03-14T12:00');
const STANDUP: Rule = { freq: 'weekly', byWeekday: [1, 3], count: 6 };
const ALL = [at('2026-03-14T00:00'), at('2026-05-01T00:00')] as const;

type Exceptions = BookingService & {
  cancelOccurrence(bookingId: string, occurrenceStart: number): unknown;
  moveOccurrence(bookingId: string, occurrenceStart: number, newStart: number): unknown;
};

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof BookingError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a BookingError');
}

function setup(): { clock: ManualClock; service: Exceptions; roomId: string; seriesId: string } {
  const clock = new ManualClock(T0);
  const service = new BookingService({ clock }) as Exceptions;
  const room = service.addResource('Room A', 6);
  const series = service.book({
    resourceId: room.id,
    owner: 'ana',
    title: 'Standup',
    start: at('2026-03-16T09:00'),
    durationMinutes: 30,
    rule: STANDUP,
  });
  return { clock, service, roomId: room.id, seriesId: series.id };
}

function starts(service: Exceptions, roomId: string, from: number = ALL[0], to: number = ALL[1]): string[] {
  return service.agenda(roomId, from, to).map((occurrence) => formatTime(occurrence.start));
}

function oneOff(service: Exceptions, roomId: string, title: string, start: string, minutes = 30): { id: string; status: string } {
  return service.book({ resourceId: roomId, owner: 'ben', title, start: at(start), durationMinutes: minutes });
}

describe('cancelling one occurrence', () => {
  it('takes it out of the agenda, and does not extend the series', () => {
    const { service, roomId, seriesId } = setup();
    service.cancelOccurrence(seriesId, at('2026-03-18T09:00'));
    expect(starts(service, roomId)).toEqual([
      '2026-03-16T09:00',
      '2026-03-23T09:00',
      '2026-03-25T09:00',
      '2026-03-30T09:00',
      '2026-04-01T09:00',
    ]);
    expect(service.booking(seriesId).status).toBe('active');
  });

  it('frees its slot for another booking', () => {
    const { service, roomId, seriesId } = setup();
    expect(refusal(() => oneOff(service, roomId, 'Interview', '2026-03-18T09:00'))).toBe('conflict');
    service.cancelOccurrence(seriesId, at('2026-03-18T09:00'));
    expect(oneOff(service, roomId, 'Interview', '2026-03-18T09:00').status).toBe('active');
    expect(refusal(() => oneOff(service, roomId, 'Clash', '2026-03-23T09:10'))).toBe('conflict');
  });

  it('is refused for anything but a live, future occurrence of a series', () => {
    const { clock, service, roomId, seriesId } = setup();
    const single = oneOff(service, roomId, 'Review', '2026-03-17T14:00');
    expect(refusal(() => service.cancelOccurrence(single.id, at('2026-03-17T14:00')))).toBe('not_recurring');
    for (const start of ['2026-03-17T09:00', '2026-03-18T09:15', '2026-04-06T09:00', '2026-03-09T09:00']) {
      expect(refusal(() => service.cancelOccurrence(seriesId, at(start)))).toBe('not_an_occurrence');
    }
    service.cancelOccurrence(seriesId, at('2026-03-23T09:00'));
    expect(refusal(() => service.cancelOccurrence(seriesId, at('2026-03-23T09:00')))).toBe('already_cancelled');
    expect(refusal(() => service.cancelOccurrence('bk_404', at('2026-03-23T09:00')))).toBe('unknown_booking');
    clock.advance(at('2026-03-18T09:00') - T0);
    expect(refusal(() => service.cancelOccurrence(seriesId, at('2026-03-18T09:00')))).toBe('in_the_past');
    service.cancel(seriesId);
    expect(refusal(() => service.cancelOccurrence(seriesId, at('2026-03-25T09:00')))).toBe('already_cancelled');
  });
});

describe('moving one occurrence', () => {
  it('shows it at its new time in any window that holds it, named by its original start', () => {
    const { service, roomId, seriesId } = setup();
    service.moveOccurrence(seriesId, at('2026-03-18T09:00'), at('2026-03-18T09:15'));
    service.moveOccurrence(seriesId, at('2026-04-01T09:00'), at('2026-03-20T14:00'));
    const from = at('2026-03-16T00:00');
    const to = at('2026-03-21T00:00');
    expect(
      service
        .agenda(roomId, from, to)
        .map((occurrence) => [
          formatTime(occurrence.start),
          formatTime((occurrence as unknown as { originalStart: number }).originalStart),
        ]),
    ).toEqual([
      ['2026-03-16T09:00', '2026-03-16T09:00'],
      ['2026-03-18T09:15', '2026-03-18T09:00'],
      ['2026-03-20T14:00', '2026-04-01T09:00'],
    ]);
    expect(starts(service, roomId, at('2026-03-30T00:00'), at('2026-04-02T00:00'))).toEqual(['2026-03-30T09:00']);
    expect(service.renderAgenda(roomId, from, to).split('\n')).toEqual([
      '2026-03-16',
      '  09:00-09:30  Standup (ana)',
      '2026-03-18',
      '  09:15-09:45  Standup (ana)  (moved from 2026-03-18T09:00)',
      '2026-03-20',
      '  14:00-14:30  Standup (ana)  (moved from 2026-04-01T09:00)',
    ]);
    service.moveOccurrence(seriesId, at('2026-03-18T09:00'), at('2026-03-19T10:00'));
    expect(starts(service, roomId, from, to)).toEqual(['2026-03-16T09:00', '2026-03-19T10:00', '2026-03-20T14:00']);
    expect(refusal(() => service.moveOccurrence(seriesId, at('2026-03-20T14:00'), at('2026-03-20T15:00')))).toBe(
      'not_an_occurrence',
    );
  });

  it('keeps the slot rules: opening hours, no overlap with anything else, not into the past', () => {
    const { service, roomId, seriesId } = setup();
    oneOff(service, roomId, 'Review', '2026-03-26T11:00', 60);
    expect(refusal(() => service.moveOccurrence(seriesId, at('2026-03-25T09:00'), at('2026-03-26T11:30')))).toBe('conflict');
    expect(refusal(() => service.moveOccurrence(seriesId, at('2026-03-18T09:00'), at('2026-03-16T09:15')))).toBe('conflict');
    expect(refusal(() => service.moveOccurrence(seriesId, at('2026-03-18T09:00'), at('2026-03-18T19:45')))).toBe(
      'outside_hours',
    );
    expect(refusal(() => service.moveOccurrence(seriesId, at('2026-03-18T09:00'), at('2026-03-14T11:00')))).toBe(
      'in_the_past',
    );
    const day = [at('2026-03-18T00:00'), at('2026-03-19T00:00')] as const;
    expect(starts(service, roomId, ...day)).toEqual(['2026-03-18T09:00']);
    service.moveOccurrence(seriesId, at('2026-03-18T09:00'), at('2026-03-18T09:20'));
    expect(starts(service, roomId, ...day)).toEqual(['2026-03-18T09:20']);
  });

  it('frees its old slot and takes its new one', () => {
    const { service, roomId, seriesId } = setup();
    service.moveOccurrence(seriesId, at('2026-03-25T09:00'), at('2026-03-26T14:00'));
    expect(oneOff(service, roomId, 'Interview', '2026-03-25T09:00').status).toBe('active');
    expect(refusal(() => oneOff(service, roomId, 'Clash', '2026-03-26T14:15'))).toBe('conflict');
  });

  it('can be cancelled after the move, by its original start', () => {
    const { service, roomId, seriesId } = setup();
    service.moveOccurrence(seriesId, at('2026-03-23T09:00'), at('2026-03-24T10:00'));
    service.cancelOccurrence(seriesId, at('2026-03-23T09:00'));
    expect(starts(service, roomId, at('2026-03-23T00:00'), at('2026-03-25T00:00'))).toEqual([]);
    expect(refusal(() => service.moveOccurrence(seriesId, at('2026-03-23T09:00'), at('2026-03-24T11:00')))).toBe(
      'already_cancelled',
    );
    expect(oneOff(service, roomId, 'Fill', '2026-03-24T10:00').status).toBe('active');
  });
});

describe('the calendar file', () => {
  it('lists cancellations as EXDATEs and moves as VEVENTs of their own', () => {
    const { service, seriesId } = setup();
    service.cancelOccurrence(seriesId, at('2026-03-23T09:00'));
    service.cancelOccurrence(seriesId, at('2026-03-18T09:00'));
    service.moveOccurrence(seriesId, at('2026-03-30T09:00'), at('2026-03-31T08:00'));
    service.moveOccurrence(seriesId, at('2026-03-25T09:00'), at('2026-03-26T11:00'));
    service.moveOccurrence(seriesId, at('2026-03-16T09:00'), at('2026-03-17T09:00'));
    service.cancelOccurrence(seriesId, at('2026-03-16T09:00'));
    expect(service.ics(seriesId).split('\r\n')).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//rooms//bookings//EN',
      'BEGIN:VEVENT',
      'UID:bk_1@rooms.example',
      'DTSTART:20260316T090000Z',
      'DTEND:20260316T093000Z',
      'SUMMARY:Standup',
      'LOCATION:Room A',
      'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE;COUNT=6',
      'EXDATE:20260316T090000Z',
      'EXDATE:20260318T090000Z',
      'EXDATE:20260323T090000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:bk_1@rooms.example',
      'RECURRENCE-ID:20260325T090000Z',
      'DTSTART:20260326T110000Z',
      'DTEND:20260326T113000Z',
      'SUMMARY:Standup',
      'LOCATION:Room A',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:bk_1@rooms.example',
      'RECURRENCE-ID:20260330T090000Z',
      'DTSTART:20260331T080000Z',
      'DTEND:20260331T083000Z',
      'SUMMARY:Standup',
      'LOCATION:Room A',
      'END:VEVENT',
      'END:VCALENDAR',
    ]);
  });
});

describe('notices', () => {
  it('tell the owner about each cancelled and moved occurrence', () => {
    const { service, seriesId } = setup();
    service.moveOccurrence(seriesId, at('2026-03-25T09:00'), at('2026-03-26T11:00'));
    service.cancelOccurrence(seriesId, at('2026-03-25T09:00'));
    service.cancelOccurrence(seriesId, at('2026-03-18T09:00'));
    expect(service.outbox.list('ana').map((notice) => [notice.kind, notice.text])).toEqual([
      ['booked', 'Booked Standup in Room A, 2026-03-16T09:00-09:30, weekly on Mon, Wed, 6 times'],
      ['occurrence_moved', 'Moved Standup from 2026-03-25T09:00 to 2026-03-26T11:00'],
      ['occurrence_cancelled', 'Cancelled Standup on 2026-03-26T11:00'],
      ['occurrence_cancelled', 'Cancelled Standup on 2026-03-18T09:00'],
    ]);
  });
});

describe('what already held still holds', () => {
  it('expands, conflicts, exports and cancels a whole series as before', () => {
    const { service, roomId, seriesId } = setup();
    expect(starts(service, roomId)).toEqual([
      '2026-03-16T09:00',
      '2026-03-18T09:00',
      '2026-03-23T09:00',
      '2026-03-25T09:00',
      '2026-03-30T09:00',
      '2026-04-01T09:00',
    ]);
    expect(refusal(() => oneOff(service, roomId, 'Clash', '2026-03-30T09:15'))).toBe('conflict');
    expect(service.ics(seriesId)).not.toContain('EXDATE');
    service.cancel(seriesId);
    expect(starts(service, roomId)).toEqual([]);
  });
});
