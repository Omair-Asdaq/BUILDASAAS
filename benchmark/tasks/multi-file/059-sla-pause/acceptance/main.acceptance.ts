// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { BusinessCalendar } from '../snapshot/src/calendar.js';
import { ManualClock, at } from '../snapshot/src/clock.js';
import { describeTarget } from '../snapshot/src/format.js';
import { SlaService } from '../snapshot/src/service.js';

const NINE_TO_FIVE = { start: '09:00', end: '17:00' };
const OFFICE = new BusinessCalendar({
  hours: { 1: NINE_TO_FIVE, 2: NINE_TO_FIVE, 3: NINE_TO_FIVE, 4: NINE_TO_FIVE, 5: NINE_TO_FIVE },
  holidays: ['2026-03-20'],
});

function setup(start = at('2026-03-16T10:00')): { clock: ManualClock; sla: SlaService } {
  const clock = new ManualClock(start);
  return { clock, sla: new SlaService({ clock, calendar: OFFICE }) };
}

describe('pending tickets', () => {
  it('pause the resolution clock in business hours, and move its deadline', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Export fails', 'high');
    clock.set(at('2026-03-16T10:30'));
    sla.respond(ticket.id);
    clock.set(at('2026-03-16T12:00'));
    sla.setStatus(ticket.id, 'pending');
    clock.set(at('2026-03-16T15:00'));
    let status = sla.status(ticket.id);
    expect(status.resolution).toMatchObject({ state: 'paused', deadline: null, elapsedMinutes: 120, remainingMinutes: 360, pausedMinutes: 180 });
    expect(status.firstResponse).toMatchObject({ state: 'met', pausedMinutes: 0 });
    expect(describeTarget(status.resolution)).toBe('resolution: paused, 6h left');
    clock.set(at('2026-03-17T11:00'));
    sla.setStatus(ticket.id, 'open');
    status = sla.status(ticket.id);
    expect(status.resolution).toMatchObject({
      state: 'active',
      deadline: at('2026-03-17T17:00'),
      elapsedMinutes: 120,
      remainingMinutes: 360,
      pausedMinutes: 420,
    });
    clock.set(at('2026-03-17T16:00'));
    expect(sla.status(ticket.id).resolution).toMatchObject({ state: 'active', remainingMinutes: 60 });
    sla.setStatus(ticket.id, 'solved');
    expect(sla.status(ticket.id).resolution).toMatchObject({
      state: 'met',
      deadline: at('2026-03-17T17:00'),
      achievedAt: at('2026-03-17T16:00'),
      elapsedMinutes: 420,
      pausedMinutes: 420,
    });
  });

  it('count no pause over a weekend or a holiday', () => {
    const { clock, sla } = setup(at('2026-03-19T16:00'));
    const ticket = sla.open('Invoice wrong', 'normal');
    expect(sla.status(ticket.id).resolution.deadline).toBe(at('2026-03-25T16:00'));
    clock.set(at('2026-03-19T16:30'));
    sla.setStatus(ticket.id, 'pending');
    clock.set(at('2026-03-23T09:00'));
    sla.setStatus(ticket.id, 'open');
    expect(sla.status(ticket.id).resolution).toMatchObject({
      state: 'active',
      deadline: at('2026-03-25T16:30'),
      pausedMinutes: 30,
      elapsedMinutes: 30,
      remainingMinutes: 1410,
    });
  });

  it('pause every minute for a policy that runs around the clock', () => {
    const { clock, sla } = setup(at('2026-03-21T22:00'));
    const ticket = sla.open('Site down', 'urgent');
    sla.respond(ticket.id);
    clock.set(at('2026-03-21T23:00'));
    sla.setStatus(ticket.id, 'pending');
    clock.set(at('2026-03-22T01:00'));
    sla.setStatus(ticket.id, 'open');
    expect(sla.status(ticket.id).resolution).toMatchObject({
      state: 'active',
      deadline: at('2026-03-22T04:00'),
      pausedMinutes: 120,
      elapsedMinutes: 60,
      remainingMinutes: 180,
    });
  });

  it('never pause the first response', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('No reply yet', 'high');
    clock.set(at('2026-03-16T10:30'));
    sla.setStatus(ticket.id, 'pending');
    clock.set(at('2026-03-16T12:00'));
    const status = sla.status(ticket.id);
    expect(status.firstResponse).toMatchObject({ state: 'breached', deadline: at('2026-03-16T11:00'), pausedMinutes: 0, elapsedMinutes: 120 });
    expect(status.resolution).toMatchObject({ state: 'paused', pausedMinutes: 90, elapsedMinutes: 30, remainingMinutes: 450 });
  });

  it('leave a target breached before the pause breached, late by counted minutes only', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Slow reports', 'high');
    sla.respond(ticket.id);
    clock.set(at('2026-03-17T10:30'));
    sla.setStatus(ticket.id, 'pending');
    clock.set(at('2026-03-17T12:00'));
    const resolution = sla.status(ticket.id).resolution;
    expect(resolution).toMatchObject({
      state: 'breached',
      deadline: at('2026-03-17T10:00'),
      remainingMinutes: 0,
      elapsedMinutes: 510,
      pausedMinutes: 90,
    });
    expect(describeTarget(resolution)).toBe('resolution: breached, was due 2026-03-17 10:00');
    expect(sla.breaches()).toEqual([
      { ticketId: ticket.id, priority: 'high', kind: 'resolution', deadline: at('2026-03-17T10:00'), lateMinutes: 30 },
    ]);
  });

  it('raise no escalation and are not at risk while paused', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Billing question', 'high');
    sla.respond(ticket.id);
    clock.set(at('2026-03-16T15:00'));
    sla.setStatus(ticket.id, 'pending');
    clock.set(at('2026-03-17T12:00'));
    expect(sla.tick()).toEqual([]);
    expect(sla.atRisk()).toEqual([]);
    sla.setStatus(ticket.id, 'open');
    clock.set(at('2026-03-17T13:30'));
    expect(sla.tick().map((escalation) => [escalation.level, escalation.kind, escalation.message])).toEqual([
      ['warning', 'resolution', 'T-1 (high) resolution: 1h 30m left'],
    ]);
    expect(sla.atRisk().map((row) => [row.ticketId, row.target.kind, row.target.deadline])).toEqual([
      ['T-1', 'resolution', at('2026-03-17T15:00')],
    ]);
  });
});

describe('what already held still holds', () => {
  it('runs the clocks of a ticket that was never pending as before', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Cannot log in', 'high');
    clock.set(at('2026-03-16T10:30'));
    sla.respond(ticket.id);
    clock.set(at('2026-03-16T16:00'));
    const status = sla.status(ticket.id);
    expect(status.firstResponse).toMatchObject({ state: 'met', deadline: at('2026-03-16T11:00') });
    expect(status.resolution).toMatchObject({ state: 'active', deadline: at('2026-03-17T10:00'), elapsedMinutes: 360, remainingMinutes: 120 });
    expect(describeTarget(status.resolution)).toBe('resolution: due 2026-03-17 10:00, 2h left');
    clock.set(at('2026-03-17T11:00'));
    expect(sla.breaches()).toMatchObject([{ kind: 'resolution', lateMinutes: 60 }]);
  });
});
