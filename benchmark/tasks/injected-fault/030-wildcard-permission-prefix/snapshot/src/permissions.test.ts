import { describe, expect, it } from 'vitest';

import { can } from './permissions.js';
import { billingAdmin, billingViewer, owner } from './roles.js';

describe('can', () => {
  it('allows an exact grant and nothing else', () => {
    expect(can([billingViewer], 'invoice:read')).toBe(true);
    expect(can([billingViewer], 'invoice:void')).toBe(false);
  });

  it('allows a resource wildcard over its own resource', () => {
    expect(can([billingAdmin], 'payment:refund')).toBe(true);
  });

  it('lets the owner do anything', () => {
    expect(can([owner], 'ticket:close')).toBe(true);
  });
});
