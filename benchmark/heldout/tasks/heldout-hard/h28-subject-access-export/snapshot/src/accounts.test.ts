import { describe, expect, it } from 'vitest';

import { profileOf } from './accounts.js';
import { createApp } from './app.js';
import { ServiceError } from './errors.js';
import { Outbox } from './mailer.js';
import { checkPassword, hashPassword } from './passwords.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ServiceError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a ServiceError');
}

const HOME = { name: 'Ada Lovelace', line1: '12 Analytical Row', city: 'London', postcode: 'N1 7AA', country: 'GB' };
const FRIEND = { name: 'Mary Somerville', line1: '3 Comet Lane', city: 'Burntisland', postcode: 'KY3 9AA', country: 'GB' };

function setup() {
  const outbox = new Outbox();
  const app = createApp({ clock: () => new Date('2026-10-19T12:00:00.000Z'), mailer: outbox });
  app.accounts.create('u_ada', ' Ada@Example.com ', 'Ada Lovelace', 'correct horse battery');
  return { outbox, app };
}

describe('passwords', () => {
  it('are stored as scrypt hashes, checked in constant time', () => {
    const stored = hashPassword('correct horse battery', 'aa11');
    expect(stored).toMatch(/^scrypt\$aa11\$[0-9a-f]{64}$/);
    expect(checkPassword('correct horse battery', stored)).toBe(true);
    expect(checkPassword('correct horse batterz', stored)).toBe(false);
    expect(checkPassword('anything', 'md5$x$y')).toBe(false);
  });
});

describe('accounts', () => {
  it('are created unverified, and show only a profile', () => {
    const { app } = setup();
    const account = app.accounts.get('u_ada');
    expect(account).toMatchObject({ email: 'ada@example.com', emailVerified: false, mfaSecret: null });
    expect(checkPassword('correct horse battery', account.passwordHash)).toBe(true);
    expect(profileOf(account)).toEqual({
      id: 'u_ada',
      email: 'ada@example.com',
      emailVerified: false,
      name: 'Ada Lovelace',
      mfaEnabled: false,
      marketingOptIn: false,
      createdAt: '2026-10-19T12:00:00.000Z',
    });
  });

  it('refuse what they cannot keep', () => {
    const { app } = setup();
    expect(code(() => app.accounts.create('u_ada', 'other@example.com', 'Ada', 'long enough pw'))).toBe('duplicate');
    expect(code(() => app.accounts.create('u_bob', 'ADA@example.com', 'Bob', 'long enough pw'))).toBe('duplicate');
    expect(code(() => app.accounts.create('bob', 'bob@example.com', 'Bob', 'long enough pw'))).toBe('invalid_input');
    expect(code(() => app.accounts.create('u_bob', 'bob@example.com', 'Bob', 'short'))).toBe('invalid_input');
    expect(code(() => app.accounts.get('u_zed'))).toBe('not_found');
  });

  it('verify, turn on two-factor sign-in, and change passwords', () => {
    const { app } = setup();
    expect(app.accounts.verifyEmail('u_ada').emailVerified).toBe(true);
    expect(app.accounts.enableMfa('u_ada', 'JBSWY3DPEHPK3PXP')).toMatchObject({ mfaEnabled: true });
    expect(JSON.stringify(app.accounts.enableMfa('u_ada', 'JBSWY3DPEHPK3PXP'))).not.toContain('JBSWY3DPEHPK3PXP');
    expect(code(() => app.accounts.enableMfa('u_ada', 'not base32!'))).toBe('invalid_input');
    expect(code(() => app.accounts.changePassword('u_ada', 'wrong password', 'a new password'))).toBe('forbidden');
    app.accounts.changePassword('u_ada', 'correct horse battery', 'a new password');
    expect(checkPassword('a new password', app.accounts.get('u_ada').passwordHash)).toBe(true);
  });
});

describe('orders', () => {
  it('total their items, and keep a gift’s recipient apart from the customer', () => {
    const { app } = setup();
    const order = app.orders.place('u_ada', [{ sku: 'LAMP', qty: 2, unitPriceCents: 1999 }], HOME, FRIEND);
    expect(order).toMatchObject({ id: 'ord_1', totalCents: 3998, shipTo: HOME, giftFor: FRIEND });
    app.orders.place('u_ada', [{ sku: 'BOOK', qty: 1, unitPriceCents: 1250 }], HOME);
    expect(app.orders.forUser('u_ada').map((entry) => entry.giftFor === null)).toEqual([false, true]);
    expect(code(() => app.orders.place('u_ada', [], HOME))).toBe('invalid_input');
    expect(code(() => app.orders.place('u_ada', [{ sku: 'X', qty: 0, unitPriceCents: 1 }], HOME))).toBe('invalid_input');
    expect(code(() => app.orders.place('u_ada', [{ sku: 'X', qty: 1, unitPriceCents: 1 }], { ...HOME, city: ' ' }))).toBe(
      'invalid_input',
    );
  });
});

describe('support', () => {
  it('shows a customer their ticket without internal notes, agents by first name', () => {
    const { app } = setup();
    const ticket = app.desk.open('u_ada', 'Lamp flickers', 'My lamp flickers at night.');
    app.desk.note(ticket.id, 'Sam Rivera', 'Known batch fault; replace.');
    app.desk.reply(ticket.id, 'Sam Rivera', 'Sorry! A new lamp is on its way.');
    app.desk.close(ticket.id);
    expect(app.desk.forUser('u_ada')[0]?.messages).toHaveLength(3);
    expect(app.desk.customerView(ticket.id)).toEqual({
      id: ticket.id,
      subject: 'Lamp flickers',
      status: 'closed',
      messages: [
        { from: 'you', body: 'My lamp flickers at night.', at: '2026-10-19T12:00:00.000Z' },
        { from: 'Sam', body: 'Sorry! A new lamp is on its way.', at: '2026-10-19T12:00:00.000Z' },
      ],
    });
    expect(app.desk.follow(ticket.id, 'Thanks!').status).toBe('open');
    expect(code(() => app.desk.reply('tkt_9', 'Sam Rivera', 'Hello'))).toBe('not_found');
  });
});

describe('consents and activity', () => {
  it('keep every consent as it happened, and the latest choice per purpose', () => {
    const { app } = setup();
    app.consents.record('u_ada', 'marketing_email', true, 'signup');
    app.consents.record('u_ada', 'analytics', true, 'signup');
    app.consents.record('u_ada', 'marketing_email', false, 'settings');
    expect(app.consents.history('u_ada')).toHaveLength(3);
    expect(app.consents.current('u_ada')).toEqual({ marketing_email: false, analytics: true, partners: false });
  });

  it('record who did what to an account', () => {
    const { app } = setup();
    app.activity.record('u_ada', 'signed_in', 'u_ada', '203.0.113.9');
    app.activity.record('u_ada', 'password_reset', 'staff_sam');
    expect(app.activity.forUser('u_ada').map((entry) => [entry.kind, entry.actorId])).toEqual([
      ['signed_in', 'u_ada'],
      ['password_reset', 'staff_sam'],
    ]);
    expect(app.activity.byActor('staff_sam')).toHaveLength(1);
  });
});

describe('receipts', () => {
  it('go to the account’s verified address only', () => {
    const { app, outbox } = setup();
    const order = app.orders.place('u_ada', [{ sku: 'LAMP', qty: 2, unitPriceCents: 1999 }], HOME);
    expect(code(() => app.receipts.send(order.id))).toBe('unverified');
    expect(outbox.sent()).toEqual([]);
    app.accounts.verifyEmail('u_ada');
    expect(app.receipts.send(order.id)).toBe('ada@example.com');
    expect(outbox.sent()[0]).toMatchObject({ to: 'ada@example.com', subject: 'Your receipt for ord_1' });
    expect(outbox.sent()[0]?.text).toContain('Total  39.98');
  });
});

describe('downloading one’s data', () => {
  it('gives the profile and the orders, never a credential, a gift saying only that it is one', () => {
    const { app } = setup();
    app.accounts.enableMfa('u_ada', 'JBSWY3DPEHPK3PXP');
    app.orders.place('u_ada', [{ sku: 'LAMP', qty: 1, unitPriceCents: 1999 }], HOME, FRIEND);
    const text = app.exportAccount('u_ada');
    const data = JSON.parse(text) as { profile: Record<string, unknown>; orders: Record<string, unknown>[] };
    expect(data.profile).toMatchObject({ id: 'u_ada', mfaEnabled: true });
    expect(data.orders).toMatchObject([{ id: 'ord_1', gift: true, shipTo: HOME }]);
    expect(text).not.toContain(app.accounts.get('u_ada').passwordHash);
    expect(text).not.toContain('JBSWY3DPEHPK3PXP');
    expect(text).not.toContain('Mary Somerville');
  });
});
