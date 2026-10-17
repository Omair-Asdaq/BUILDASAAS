import { describe, expect, it } from 'vitest';

import { DAY, MINUTE, ManualClock } from './clock.js';
import { AuditError } from './errors.js';
import { describeRecord, type AuditInput, type Category } from './events.js';
import { AuditLog } from './log.js';
import type { Query } from './query.js';
import { redactDetails } from './redact.js';
import { RetentionPolicies, describePolicies } from './retention.js';
import { failedLoginBursts } from './suspicious.js';
import { describeSweep } from './sweep.js';

const T0 = Date.parse('2026-03-14T09:00:00.000Z');

function setup(retention: Partial<Record<Category, number | null>> = {}): { clock: ManualClock; log: AuditLog } {
  const clock = new ManualClock(T0);
  return { clock, log: new AuditLog({ clock, retention }) };
}

function login(tenant: string, user: string, details: AuditInput['details'] = {}): AuditInput {
  return { tenant, actor: user, action: 'user.login', category: 'auth', subject: user, details };
}

function refused(run: () => unknown): AuditError {
  try {
    run();
  } catch (error) {
    if (error instanceof AuditError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected an AuditError');
}

const refusal = (run: () => unknown): string => refused(run).code;

describe('recording', () => {
  it('refuses an event it cannot store, naming every problem', () => {
    const { log } = setup();
    const error = refused(() => log.record({ tenant: 'Acme', actor: ' ', action: 'login', category: 'auth', subject: 'x' }));
    expect(error.code).toBe('invalid_event');
    expect(error.message).toBe("tenant 'Acme' is not like acme; the actor is empty; action 'login' is not like user.login");
    expect(refusal(() => log.record({ ...login('acme', 'alice'), category: 'payroll' as Category }))).toBe('invalid_event');
    expect(refusal(() => log.record(login('acme', 'alice', { nested: {} as unknown as string })))).toBe('invalid_event');
    expect(log.store.size).toBe(0);
  });

  it('numbers records in order, times them by the clock, and refuses unknown ids', () => {
    const { log, clock } = setup();
    const first = log.record(login('acme', 'alice', { ip: '10.0.0.1' }));
    clock.advance(MINUTE);
    const second = log.record(login('acme', 'bob'));
    expect([first.id, second.id, second.at]).toEqual(['rec_000001', 'rec_000002', T0 + MINUTE]);
    expect(log.get('rec_000001')).toEqual(first);
    expect(describeRecord(first)).toBe('2026-03-14T09:00:00.000Z acme alice user.login (auth) on alice');
    expect(refusal(() => log.get('rec_000009'))).toBe('unknown_record');
  });
});

describe('queries', () => {
  it('filter, and page by id', () => {
    const { log, clock } = setup();
    for (const user of ['alice', 'bob', 'carol']) {
      log.record(login('acme', user));
      clock.advance(MINUTE);
    }
    log.record({ tenant: 'beta', actor: 'dave', action: 'invoice.paid', category: 'billing', subject: 'inv-1' });
    const page = log.query({ tenant: 'acme', limit: 2 });
    expect([page.records.map((record) => record.id), page.next]).toEqual([['rec_000001', 'rec_000002'], 'rec_000002']);
    const rest = log.query({ tenant: 'acme', limit: 2, after: page.next ?? undefined });
    expect([rest.records.map((record) => record.id), rest.next]).toEqual([['rec_000003'], null]);
    expect(log.query({ actionPrefix: 'invoice.' }).records.map((record) => record.subject)).toEqual(['inv-1']);
    expect(log.query({ from: T0 + MINUTE, to: T0 + 2 * MINUTE }).records.map((record) => record.actor)).toEqual(['bob', 'carol']);
    expect(log.query({ category: 'auth', actor: 'carol' }).records).toHaveLength(1);
    const bad: Query[] = [{ limit: 0 }, { limit: 501 }, { limit: 1.5 }, { from: T0 + 1, to: T0 }, { category: 'payroll' as Category }];
    for (const query of bad) {
      expect(refusal(() => log.query(query))).toBe('invalid_query');
    }
  });
});

describe('retention', () => {
  it('has defaults, takes overrides, and refuses what it cannot keep', () => {
    const policies = new RetentionPolicies({ auth: 30 });
    expect(policies.list()).toEqual([
      { category: 'auth', keepDays: 30 },
      { category: 'billing', keepDays: null },
      { category: 'admin', keepDays: 365 },
      { category: 'data_access', keepDays: 30 },
    ]);
    expect(describePolicies(policies)).toBe('auth 30d, billing forever, admin 365d, data_access 30d');
    for (const [category, keepDays] of [['auth', 0], ['auth', 3651], ['auth', 1.5], ['payroll', 30]] as const) {
      expect(refusal(() => policies.set(category, keepDays))).toBe('invalid_policy');
    }
  });

  it('sweeps what its category no longer keeps, and keeps a history', () => {
    const { log, clock } = setup({ auth: 30 });
    log.record(login('acme', 'alice'));
    log.record({ tenant: 'acme', actor: 'alice', action: 'report.exported', category: 'data_access', subject: 'report-7' });
    log.record({ tenant: 'acme', actor: 'bob', action: 'invoice.paid', category: 'billing', subject: 'inv-1' });
    clock.advance(30 * DAY - 1);
    expect(log.sweep()).toMatchObject({ at: T0 + 30 * DAY - 1, deleted: 0 });
    expect(describeSweep(log.sweep())).toBe('swept nothing');
    clock.advance(1);
    const report = log.sweep();
    expect(report).toMatchObject({ deleted: 2, byCategory: { auth: 1, data_access: 1 } });
    expect(describeSweep(report)).toBe('swept 2 records (auth 1, data_access 1)');
    expect(log.query().records.map((record) => record.id)).toEqual(['rec_000003']);
    expect(log.sweeps().map((each) => each.deleted)).toEqual([0, 0, 2]);
  });

  it('records who changed a policy', () => {
    const { log } = setup();
    log.setRetention('auth', 7, 'admin@us');
    log.setRetention('billing', null, 'admin@us');
    expect(log.policies.keepDaysOf('auth')).toBe(7);
    expect(log.query({ actionPrefix: 'retention.' }).records.map((record) => [record.tenant, record.subject, record.details.keepDays])).toEqual([
      ['platform', 'auth', 7],
      ['platform', 'billing', 'forever'],
    ]);
    expect(refusal(() => log.setRetention('auth', -1, 'admin@us'))).toBe('invalid_policy');
    expect(log.store.size).toBe(2);
  });
});

describe('personal details', () => {
  it('are redacted by key', () => {
    expect(redactDetails({ email: 'a@b.test', plan: 'pro', ip: '1.2.3.4' })).toEqual({
      email: '[redacted]',
      plan: 'pro',
      ip: '[redacted]',
    });
    expect(redactDetails({ plan: 'pro' }, ['plan'])).toEqual({ plan: '[redacted]' });
  });

  it('are all redacted from what a forgotten person did or had done to them', () => {
    const { log } = setup();
    log.record(login('acme', 'alice', { ip: '10.0.0.1', method: 'password' }));
    log.record({ tenant: 'acme', actor: 'bob', action: 'user.invited', category: 'admin', subject: 'alice', details: { email: 'alice@acme.test' } });
    log.record(login('acme', 'bob', { ip: '10.0.0.2' }));
    expect(log.forget('alice', 'dpo')).toMatchObject({ subject: 'alice', redacted: 2 });
    expect(log.get('rec_000001').details).toEqual({ ip: '[redacted]', method: '[redacted]' });
    expect(log.get('rec_000002').details).toEqual({ email: '[redacted]' });
    expect(log.get('rec_000003').details).toEqual({ ip: '10.0.0.2' });
    expect(log.query({ actionPrefix: 'subject.' }).records).toMatchObject([
      { tenant: 'platform', actor: 'dpo', category: 'admin', subject: 'alice', details: { records: 2 } },
    ]);
  });
});

describe('exports', () => {
  it('write CSV and JSON lines with personal details redacted', () => {
    const { log } = setup();
    log.record(login('acme', 'alice', { ip: '10.0.0.1', method: 'password' }));
    log.record({
      tenant: 'acme',
      actor: 'bob',
      action: 'invoice.paid',
      category: 'billing',
      subject: 'inv-1',
      details: { amount: 1200, note: 'paid, "late"' },
    });
    expect(log.exportCsv().split('\n')).toEqual([
      'id,at,tenant,actor,action,category,subject,details',
      'rec_000001,2026-03-14T09:00:00.000Z,acme,alice,user.login,auth,alice,ip=[redacted];method=password',
      'rec_000002,2026-03-14T09:00:00.000Z,acme,bob,invoice.paid,billing,inv-1,"amount=1200;note=paid, ""late"""',
    ]);
    expect(JSON.parse(log.exportJsonLines({ category: 'auth' }))).toEqual({
      id: 'rec_000001',
      at: '2026-03-14T09:00:00.000Z',
      tenant: 'acme',
      actor: 'alice',
      action: 'user.login',
      category: 'auth',
      subject: 'alice',
      details: { ip: '[redacted]', method: 'password' },
    });
  });
});

describe('digests', () => {
  it("sum up a day's records by category and actor", () => {
    const { log, clock } = setup();
    log.record(login('acme', 'alice'));
    log.record(login('acme', 'bob'));
    log.record(login('acme', 'alice'));
    log.record({ tenant: 'acme', actor: 'bob', action: 'invoice.paid', category: 'billing', subject: 'inv-1' });
    clock.advance(DAY);
    log.record(login('acme', 'carol'));
    expect(log.digest('2026-03-14')).toBe(['2026-03-14: 4 records', '  auth 3', '  billing 1', '  busiest: alice 2, bob 2'].join('\n'));
    expect(log.digest('2026-03-15')).toBe(['2026-03-15: 1 record', '  auth 1', '  busiest: carol 1'].join('\n'));
    expect(log.digest('2026-03-16')).toBe('2026-03-16: 0 records');
    expect(refusal(() => log.digest('14/03/2026'))).toBe('invalid_query');
  });
});

describe('failed logins', () => {
  it('are found in bursts per subject within a window', () => {
    const { log, clock } = setup();
    const fail = (user: string): void => {
      log.record({ tenant: 'acme', actor: user, action: 'user.login_failed', category: 'auth', subject: user });
    };
    fail('alice');
    clock.advance(MINUTE);
    fail('alice');
    fail('bob');
    clock.advance(MINUTE);
    fail('alice');
    clock.advance(MINUTE);
    fail('alice');
    clock.advance(10 * MINUTE);
    fail('alice');
    fail('bob');
    const records = log.query().records;
    expect(failedLoginBursts(records, 5 * MINUTE, 3)).toEqual([
      { tenant: 'acme', subject: 'alice', count: 4, from: T0, to: T0 + 3 * MINUTE },
    ]);
    expect(failedLoginBursts(records, 20 * MINUTE, 2).map((burst) => [burst.subject, burst.count])).toEqual([
      ['alice', 5],
      ['bob', 2],
    ]);
  });
});
