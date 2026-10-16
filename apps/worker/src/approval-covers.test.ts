import { describe, expect, it } from 'vitest';

import { coveringApproval } from './approval-covers.js';

const approved = (operations: string[], actor: string | null = 'ops') => ({
  outcome: 'approved',
  actor,
  operations,
});

describe('coveringApproval', () => {
  it('approves only when one record names every requested operation', () => {
    const records = [approved(['deploy staging'])];
    expect(coveringApproval(records, ['deploy staging'])).toEqual({ approved: true, by: 'ops' });
    expect(coveringApproval(records, ['deploy production'])).toEqual({ approved: false, by: null });
  });

  it('never approves an empty request, however many approvals exist', () => {
    expect(coveringApproval([approved(['deploy staging'])], [])).toEqual({
      approved: false,
      by: null,
    });
  });

  it('ignores an approval with no actor or a non-approved outcome', () => {
    const records = [approved(['x'], null), { outcome: 'denied', actor: 'ops', operations: ['x'] }];
    expect(coveringApproval(records, ['x'])).toEqual({ approved: false, by: null });
  });
});
