// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { DAY, HOUR, ManualClock } from '../snapshot/src/clock.js';
import { AuditError } from '../snapshot/src/errors.js';
import type { AuditInput } from '../snapshot/src/events.js';
import { AuditLog } from '../snapshot/src/log.js';
import type { Query } from '../snapshot/src/query.js';
import { describeSweep } from '../snapshot/src/sweep.js';

const T0 = Date.parse('2026-01-01T09:00:00.000Z');

interface HoldInput {
  id: string;
  reason: string;
  by: string;
  tenant?: string;
  subject?: string;
  category?: string;
  from?: number;
  to?: number;
}

interface Hold {
  id: string;
  reason: string;
  criteria: Record<string, unknown>;
  placedBy: string;
  placedAt: number;
  releasedBy: string | null;
  releasedAt: number | null;
}

interface Legal {
  placeHold(input: HoldInput): Hold;
  releaseHold(id: string, by: string): Hold;
  holds(): Hold[];
  holdsOf(recordId: string): string[];
}

const legal = (log: AuditLog): Legal => log as unknown as Legal;

function setup(): { clock: ManualClock; log: AuditLog } {
  const clock = new ManualClock(T0);
  return { clock, log: new AuditLog({ clock, retention: { auth: 30, data_access: 30, admin: 365 } }) };
}

function login(tenant: string, user: string, details: AuditInput['details'] = {}): AuditInput {
  return { tenant, actor: user, action: 'user.login', category: 'auth', subject: user, details };
}

function heldQuery(held: boolean, rest: Query = {}): Query {
  return { ...rest, held } as Query;
}

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AuditError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an AuditError');
}

describe('legal holds', () => {
  it('are placed with the criteria given, recorded, and refused when they could not apply', () => {
    const { log } = setup();
    const hold = legal(log).placeHold({ id: 'litigation-acme', reason: 'Acme v. Us', by: 'legal@us', tenant: 'acme', category: 'auth' });
    expect(hold).toEqual({
      id: 'litigation-acme',
      reason: 'Acme v. Us',
      criteria: { tenant: 'acme', category: 'auth' },
      placedBy: 'legal@us',
      placedAt: T0,
      releasedBy: null,
      releasedAt: null,
    });
    expect(log.query({ actionPrefix: 'hold.' }).records).toMatchObject([
      { tenant: 'acme', actor: 'legal@us', action: 'hold.placed', category: 'admin', subject: 'litigation-acme', details: { reason: 'Acme v. Us' } },
    ]);
    const bad: HoldInput[] = [
      { id: 'Bad Id', reason: 'x', by: 'legal', tenant: 'acme' },
      { id: 'h-1', reason: '  ', by: 'legal', tenant: 'acme' },
      { id: 'h-2', reason: 'x', by: 'legal' },
      { id: 'h-3', reason: 'x', by: 'legal', category: 'payroll' },
      { id: 'h-4', reason: 'x', by: 'legal', from: T0 + DAY, to: T0 },
    ];
    for (const input of bad) {
      expect(refusal(() => legal(log).placeHold(input))).toBe('invalid_hold');
    }
    expect(refusal(() => legal(log).placeHold({ id: 'litigation-acme', reason: 'again', by: 'legal', tenant: 'beta' }))).toBe(
      'duplicate_hold',
    );
    expect(legal(log).holds().map((each) => each.id)).toEqual(['litigation-acme']);
    expect(log.query({ actionPrefix: 'hold.' }).records).toHaveLength(1);
  });

  it('are released once, and recorded', () => {
    const { log, clock } = setup();
    legal(log).placeHold({ id: 'audit-2026', reason: 'external audit', by: 'cfo', category: 'billing' });
    clock.advance(DAY);
    expect(legal(log).releaseHold('audit-2026', 'cfo')).toMatchObject({ id: 'audit-2026', releasedBy: 'cfo', releasedAt: T0 + DAY });
    expect(refusal(() => legal(log).releaseHold('audit-2026', 'cfo'))).toBe('hold_released');
    expect(refusal(() => legal(log).releaseHold('nope', 'cfo'))).toBe('unknown_hold');
    expect(refusal(() => legal(log).placeHold({ id: 'audit-2026', reason: 'again', by: 'cfo', category: 'billing' }))).toBe(
      'duplicate_hold',
    );
    expect(log.query({ actionPrefix: 'hold.' }).records.map((record) => [record.action, record.tenant, record.subject, record.at])).toEqual([
      ['hold.placed', 'platform', 'audit-2026', T0],
      ['hold.released', 'platform', 'audit-2026', T0 + DAY],
    ]);
    expect(legal(log).holds().map((each) => [each.id, each.releasedAt])).toEqual([['audit-2026', T0 + DAY]]);
  });

  it('name the active holds of a record, and filter queries', () => {
    const { log, clock } = setup();
    const a = log.record(login('acme', 'alice'));
    const b = log.record({ tenant: 'acme', actor: 'bob', action: 'invoice.paid', category: 'billing', subject: 'inv-1' });
    clock.advance(DAY);
    const c = log.record(login('beta', 'carol'));
    legal(log).placeHold({ id: 'acme-auth', reason: 'r', by: 'legal', tenant: 'acme', category: 'auth' });
    legal(log).placeHold({ id: 'first-day', reason: 'r', by: 'legal', to: T0 + HOUR });
    legal(log).placeHold({ id: 'carol-case', reason: 'r', by: 'legal', subject: 'carol' });
    expect(legal(log).holdsOf(a.id)).toEqual(['acme-auth', 'first-day']);
    expect(legal(log).holdsOf(b.id)).toEqual(['first-day']);
    expect(legal(log).holdsOf(c.id)).toEqual(['carol-case']);
    expect(refusal(() => legal(log).holdsOf('rec_999999'))).toBe('unknown_record');
    legal(log).releaseHold('first-day', 'legal');
    expect(legal(log).holdsOf(b.id)).toEqual([]);
    expect(log.query(heldQuery(true)).records.map((record) => record.id)).toEqual([a.id, c.id]);
    expect(log.query(heldQuery(false, { category: 'auth' })).records).toEqual([]);
    expect(log.query(heldQuery(false)).records.map((record) => record.id)).toEqual([
      b.id,
      'rec_000004',
      'rec_000005',
      'rec_000006',
      'rec_000007',
    ]);
  });
});

describe('retention under a hold', () => {
  it('keeps expired records an active hold matches, and sweeps them once it is released', () => {
    const { log, clock } = setup();
    log.record(login('acme', 'alice'));
    log.record(login('acme', 'bob'));
    log.record(login('beta', 'carol'));
    log.record({ tenant: 'acme', actor: 'alice', action: 'report.exported', category: 'data_access', subject: 'report-7' });
    legal(log).placeHold({ id: 'litigation-acme', reason: 'Acme v. Us', by: 'legal', tenant: 'acme', category: 'auth' });
    legal(log).placeHold({ id: 'alice-dsar', reason: 'subject access request', by: 'legal', subject: 'alice' });
    clock.advance(31 * DAY);
    const report = log.sweep();
    expect(report).toEqual({
      at: T0 + 31 * DAY,
      deleted: 2,
      byCategory: { auth: 1, data_access: 1 },
      held: 2,
      heldBy: { 'alice-dsar': 1, 'litigation-acme': 2 },
    });
    expect(describeSweep(report)).toBe('swept 2 records (auth 1, data_access 1); held 2 (alice-dsar 1, litigation-acme 2)');
    expect(log.query({ category: 'auth' }).records.map((record) => record.subject)).toEqual(['alice', 'bob']);
    legal(log).releaseHold('litigation-acme', 'legal');
    expect(log.sweep()).toMatchObject({ deleted: 1, byCategory: { auth: 1 }, held: 1, heldBy: { 'alice-dsar': 1 } });
    legal(log).releaseHold('alice-dsar', 'legal');
    expect(describeSweep(log.sweep())).toBe('swept 1 record (auth 1)');
    expect(log.query({ category: 'auth' }).records).toEqual([]);
  });

  it('matches times inclusively at both ends, its own record included', () => {
    const { log, clock } = setup();
    log.record(login('acme', 'u1'));
    clock.advance(HOUR);
    log.record(login('acme', 'u2'));
    clock.advance(HOUR);
    log.record(login('acme', 'u3'));
    legal(log).placeHold({ id: 'incident-42', reason: 'breach review', by: 'security', from: T0 + HOUR, to: T0 + 2 * HOUR });
    clock.advance(30 * DAY);
    expect(log.sweep()).toMatchObject({ deleted: 1, held: 2, heldBy: { 'incident-42': 2 } });
    expect(log.query({ category: 'auth' }).records.map((record) => record.subject)).toEqual(['u2', 'u3']);
    expect(legal(log).holdsOf('rec_000004')).toEqual(['incident-42']);
    expect(describeSweep(log.sweep())).toBe('swept nothing; held 2 (incident-42 2)');
  });
});

describe('forgetting under a hold', () => {
  it('leaves held records untouched, and names them', () => {
    const { log } = setup();
    log.record(login('acme', 'alice', { ip: '10.0.0.1' }));
    log.record({ tenant: 'acme', actor: 'alice', action: 'invoice.viewed', category: 'billing', subject: 'inv-9', details: { email: 'alice@acme.test' } });
    log.record({ tenant: 'beta', actor: 'bob', action: 'user.invited', category: 'admin', subject: 'alice', details: { email: 'alice@acme.test' } });
    legal(log).placeHold({ id: 'acme-billing', reason: 'tax inquiry', by: 'legal', tenant: 'acme', category: 'billing' });
    expect(log.forget('alice', 'dpo')).toEqual({ subject: 'alice', redacted: 2, held: ['rec_000002'] });
    expect(log.get('rec_000001').details).toEqual({ ip: '[redacted]' });
    expect(log.get('rec_000002').details).toEqual({ email: 'alice@acme.test' });
    expect(log.get('rec_000003').details).toEqual({ email: '[redacted]' });
  });
});

describe('what already held still holds', () => {
  it('sweeps, forgets and queries as before when nothing is held', () => {
    const { log, clock } = setup();
    log.record(login('acme', 'alice', { ip: '10.0.0.1' }));
    log.record(login('acme', 'bob'));
    clock.advance(30 * DAY);
    expect(log.forget('alice', 'dpo')).toMatchObject({ subject: 'alice', redacted: 1 });
    const report = log.sweep();
    expect(report).toMatchObject({ deleted: 2, byCategory: { auth: 2 } });
    expect(describeSweep(report)).toBe('swept 2 records (auth 2)');
    expect(log.query().records.map((record) => record.action)).toEqual(['subject.forgotten']);
  });
});
