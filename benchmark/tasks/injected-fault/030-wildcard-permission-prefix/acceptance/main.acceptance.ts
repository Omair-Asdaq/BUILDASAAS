// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { can, matches } from '../snapshot/src/permissions.js';
import { billingAdmin, billingViewer, owner, support } from '../snapshot/src/roles.js';

describe('resource wildcards stop at the colon', () => {
  it('matches the resource and the colon only', () => {
    expect(matches('invoice:*', 'invoice:void')).toBe(true);
    expect(matches('invoice:*', 'invoice:line:edit')).toBe(true);
    expect(matches('invoice:*', 'invoices:export')).toBe(false);
    expect(matches('invoice:*', 'invoicex:read')).toBe(false);
    expect(matches('invoice:*', 'invoice')).toBe(false);
    expect(matches('*', 'anything:at:all')).toBe(true);
    expect(matches('invoice:read', 'invoice:readall')).toBe(false);
  });

  it('does not let a wildcard escalate to a look-alike resource', () => {
    expect(can([billingAdmin], 'invoices:export')).toBe(false);
    expect(can([billingAdmin], 'paymentmethods:delete')).toBe(false);
    expect(can([support], 'tickets-archive:purge')).toBe(false);
    expect(can([billingAdmin], 'invoice:void')).toBe(true);
  });

  it('lets a deny win over any allow, in any role', () => {
    expect(can([billingAdmin], 'invoice:delete')).toBe(false);
    expect(can([owner, billingAdmin], 'invoice:delete')).toBe(false);
    expect(can([owner, { name: 'no-pay', grants: ['!payment:*'] }], 'payment:refund')).toBe(false);
    expect(can([owner, { name: 'no-pay', grants: ['!payment:*'] }], 'payments:list')).toBe(true);
  });

  it('says no without a matching allow', () => {
    expect(can([], 'invoice:read')).toBe(false);
    expect(can([billingViewer, support], 'user:delete')).toBe(false);
  });
});
