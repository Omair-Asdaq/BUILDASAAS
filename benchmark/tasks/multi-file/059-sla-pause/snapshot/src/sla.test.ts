import { describe, expect, it } from 'vitest';

import { addBusinessMinutes, businessMinutesBetween } from './business.js';
import { AROUND_THE_CLOCK, BusinessCalendar, type CalendarSpec } from './calendar.js';
import { ManualClock, at } from './clock.js';
import { SlaError } from './errors.js';
import { describeTarget, formatMinutes, formatTime } from './format.js';
import { Policies, type Policy } from './policies.js';
import { SlaService } from './service.js';
import { TicketStore } from './tickets.js';

const NINE_TO_FIVE = { start: '09:00', end: '17:00' };
const OFFICE = new BusinessCalendar({
  hours: { 1: NINE_TO_FIVE, 2: NINE_TO_FIVE, 3: NINE_TO_FIVE, 4: NINE_TO_FIVE, 5: NINE_TO_FIVE },
  holidays: ['2026-03-20'],
});

function setup(start = at('2026-03-16T10:00')): { clock: ManualClock; sla: SlaService } {
  const clock = new ManualClock(start);
  return { clock, sla: new SlaService({ clock, calendar: OFFICE }) };
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SlaError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an SlaError');
}

describe('calendars', () => {
  it('know when work is done, holidays included', () => {
    expect(OFFICE.isWorking(at('2026-03-16T09:00'))).toBe(true);
    expect(OFFICE.isWorking(at('2026-03-16T17:00'))).toBe(false);
    expect(OFFICE.isWorking(at('2026-03-20T10:00'))).toBe(false);
    expect(OFFICE.isWorking(at('2026-03-21T10:00'))).toBe(false);
    expect(OFFICE.nextWorking(at('2026-03-19T17:30'))).toBe(at('2026-03-23T09:00'));
    expect(OFFICE.nextWorking(at('2026-03-16T12:00'))).toBe(at('2026-03-16T12:00'));
    expect(AROUND_THE_CLOCK.isWorking(at('2026-03-22T03:00'))).toBe(true);
  });

  it('refuse hours they cannot use', () => {
    const bad: CalendarSpec[] = [
      { hours: { 1: { start: '9:00', end: '17:00' } } },
      { hours: { 1: { start: '17:00', end: '09:00' } } },
      { hours: { 7: NINE_TO_FIVE } },
      { hours: {} },
      { hours: { 1: NINE_TO_FIVE }, holidays: ['25/12/2026'] },
    ];
    for (const spec of bad) {
      expect(refusal(() => new BusinessCalendar(spec))).toBe('invalid_calendar');
    }
  });

  it('count and add working minutes across nights, weekends and holidays', () => {
    expect(businessMinutesBetween(OFFICE, at('2026-03-16T10:00'), at('2026-03-16T12:00'))).toBe(120);
    expect(businessMinutesBetween(OFFICE, at('2026-03-16T16:00'), at('2026-03-17T10:00'))).toBe(120);
    expect(businessMinutesBetween(OFFICE, at('2026-03-19T16:00'), at('2026-03-23T10:00'))).toBe(120);
    expect(businessMinutesBetween(OFFICE, at('2026-03-21T10:00'), at('2026-03-22T18:00'))).toBe(0);
    expect(businessMinutesBetween(OFFICE, at('2026-03-17T10:00'), at('2026-03-16T10:00'))).toBe(0);
    expect(addBusinessMinutes(OFFICE, at('2026-03-16T10:00'), 480)).toBe(at('2026-03-17T10:00'));
    expect(addBusinessMinutes(OFFICE, at('2026-03-19T16:00'), 120)).toBe(at('2026-03-23T10:00'));
    expect(addBusinessMinutes(OFFICE, at('2026-03-21T12:00'), 30)).toBe(at('2026-03-23T09:30'));
    expect(addBusinessMinutes(OFFICE, at('2026-03-16T08:00'), 60)).toBe(at('2026-03-16T10:00'));
    expect(addBusinessMinutes(AROUND_THE_CLOCK, at('2026-03-21T22:00'), 240)).toBe(at('2026-03-22T02:00'));
  });
});

describe('policies and tickets', () => {
  it('replace the default policies, and refuse ones they cannot use', () => {
    const policies = new Policies([{ priority: 'normal', firstResponseMinutes: 120, resolutionMinutes: 960, businessHours: true }]);
    expect(policies.list().map((policy) => [policy.priority, policy.firstResponseMinutes, policy.resolutionMinutes, policy.businessHours])).toEqual([
      ['urgent', 30, 240, false],
      ['high', 60, 480, true],
      ['normal', 120, 960, true],
      ['low', 480, 2400, true],
    ]);
    const bad = [
      { priority: 'normal', firstResponseMinutes: 0, resolutionMinutes: 960, businessHours: true },
      { priority: 'normal', firstResponseMinutes: 30.5, resolutionMinutes: 960, businessHours: true },
      { priority: 'normal', firstResponseMinutes: 600, resolutionMinutes: 480, businessHours: true },
      { priority: 'critical', firstResponseMinutes: 30, resolutionMinutes: 60, businessHours: true },
    ] as Policy[];
    for (const policy of bad) {
      expect(refusal(() => policies.set(policy))).toBe('invalid_policy');
    }
  });

  it('keep the first response, the solve, and every status change', () => {
    const store = new TicketStore();
    const ticket = store.open('Cannot log in', 'high', at('2026-03-16T10:00'));
    expect(ticket).toEqual({
      id: 'T-1',
      subject: 'Cannot log in',
      priority: 'high',
      status: 'open',
      createdAt: at('2026-03-16T10:00'),
      firstResponseAt: null,
      solvedAt: null,
      history: [],
    });
    store.respond('T-1', at('2026-03-16T10:30'));
    expect(store.respond('T-1', at('2026-03-16T11:00')).firstResponseAt).toBe(at('2026-03-16T10:30'));
    store.move('T-1', 'pending', at('2026-03-16T12:00'));
    store.move('T-1', 'open', at('2026-03-16T13:00'));
    const solved = store.move('T-1', 'solved', at('2026-03-16T14:00'));
    expect(solved.solvedAt).toBe(at('2026-03-16T14:00'));
    expect(solved.history.map((change) => `${change.from}->${change.to}`)).toEqual(['open->pending', 'pending->open', 'open->solved']);
    expect(refusal(() => store.move('T-1', 'pending', at('2026-03-16T15:00')))).toBe('invalid_transition');
    store.move('T-1', 'closed', at('2026-03-16T15:00'));
    expect(refusal(() => store.respond('T-1', at('2026-03-16T16:00')))).toBe('invalid_transition');
    expect(refusal(() => store.get('T-9'))).toBe('unknown_ticket');
    expect(refusal(() => store.open(' ', 'high', 0))).toBe('invalid_ticket');
    expect(refusal(() => store.open('x', 'critical', 0))).toBe('invalid_ticket');
  });
});

describe('targets', () => {
  it('are met, or active with the minutes left', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Cannot log in', 'high');
    clock.set(at('2026-03-16T10:30'));
    sla.respond(ticket.id);
    let status = sla.status(ticket.id);
    expect(status.firstResponse).toMatchObject({
      state: 'met',
      minutes: 60,
      deadline: at('2026-03-16T11:00'),
      achievedAt: at('2026-03-16T10:30'),
      elapsedMinutes: 30,
      remainingMinutes: 0,
    });
    expect(status.resolution).toMatchObject({
      state: 'active',
      minutes: 480,
      deadline: at('2026-03-17T10:00'),
      achievedAt: null,
      elapsedMinutes: 30,
      remainingMinutes: 450,
    });
    clock.set(at('2026-03-16T16:00'));
    expect(describeTarget(sla.status(ticket.id).resolution)).toBe('resolution: due 2026-03-17 10:00, 2h left');
    clock.set(at('2026-03-17T09:30'));
    sla.setStatus(ticket.id, 'solved');
    status = sla.status(ticket.id);
    expect(status.resolution).toMatchObject({ state: 'met', achievedAt: at('2026-03-17T09:30'), elapsedMinutes: 450 });
    expect(describeTarget(status.resolution)).toBe('resolution: met at 2026-03-17 09:30');
  });

  it('are breached once due, and follow a change of priority', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Invoice wrong', 'normal');
    expect(sla.status(ticket.id).resolution.deadline).toBe(at('2026-03-19T10:00'));
    clock.set(at('2026-03-16T15:00'));
    expect(sla.status(ticket.id).firstResponse).toMatchObject({ state: 'breached', deadline: at('2026-03-16T14:00'), remainingMinutes: 0 });
    expect(describeTarget(sla.status(ticket.id).firstResponse)).toBe('first response: breached, was due 2026-03-16 14:00');
    sla.setPriority(ticket.id, 'low');
    expect(sla.status(ticket.id).firstResponse).toMatchObject({ state: 'active', deadline: at('2026-03-17T10:00'), remainingMinutes: 180 });
    sla.setPriority(ticket.id, 'high');
    expect(sla.breaches()).toEqual([
      { ticketId: 'T-1', priority: 'high', kind: 'first_response', deadline: at('2026-03-16T11:00'), lateMinutes: 240 },
    ]);
  });

  it('run around the clock for an urgent ticket', () => {
    const { clock, sla } = setup(at('2026-03-21T22:00'));
    const ticket = sla.open('Site down', 'urgent');
    clock.set(at('2026-03-22T01:00'));
    const status = sla.status(ticket.id);
    expect(status.firstResponse).toMatchObject({ state: 'breached', deadline: at('2026-03-21T22:30') });
    expect(status.resolution).toMatchObject({ state: 'active', deadline: at('2026-03-22T02:00'), remainingMinutes: 60 });
    expect(sla.atRisk().map((row) => [row.ticketId, row.target.kind])).toEqual([['T-1', 'resolution']]);
  });

  it('read as text', () => {
    expect([45, 120, 200, 0, 59.5].map(formatMinutes)).toEqual(['45m', '2h', '3h 20m', '0m', '1h']);
    expect(formatTime(at('2026-03-17T09:30'))).toBe('2026-03-17 09:30');
  });
});

describe('attention', () => {
  it('escalates a warning and a breach, each once', () => {
    const { clock, sla } = setup();
    const ticket = sla.open('Export fails', 'high');
    clock.set(at('2026-03-16T10:10'));
    sla.respond(ticket.id);
    clock.set(at('2026-03-16T15:00'));
    expect(sla.tick()).toEqual([]);
    clock.set(at('2026-03-16T16:00'));
    expect(sla.tick()).toEqual([
      { ticketId: 'T-1', kind: 'resolution', level: 'warning', at: at('2026-03-16T16:00'), message: 'T-1 (high) resolution: 2h left' },
    ]);
    expect(sla.tick()).toEqual([]);
    clock.set(at('2026-03-17T10:30'));
    expect(sla.tick().map((escalation) => escalation.message)).toEqual(['T-1 (high) resolution breached']);
    expect(sla.tick()).toEqual([]);
  });

  it('lists what is at risk, and reports breaches latest first', () => {
    const { clock, sla } = setup();
    sla.respond(sla.open('A', 'high').id);
    clock.set(at('2026-03-16T11:00'));
    sla.respond(sla.open('B', 'high').id);
    clock.set(at('2026-03-16T16:30'));
    expect(sla.atRisk().map((row) => [row.ticketId, row.target.remainingMinutes])).toEqual([['T-1', 90]]);
    clock.set(at('2026-03-17T12:00'));
    sla.open('C', 'urgent');
    clock.set(at('2026-03-17T14:00'));
    expect(sla.report().split('\n')).toEqual([
      'T-1  high  resolution  due 2026-03-17 10:00  4h late',
      'T-2  high  resolution  due 2026-03-17 11:00  3h late',
      'T-3  urgent  first response  due 2026-03-17 12:30  1h 30m late',
    ]);
  });
});
