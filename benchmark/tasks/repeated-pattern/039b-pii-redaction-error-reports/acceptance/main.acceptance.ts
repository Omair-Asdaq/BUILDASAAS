// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { buildErrorReport } from '../snapshot/src/reporter.js';

describe('personal data redaction, error-report surface', () => {
  it('redacts the user and the context at any depth, whatever the case', () => {
    const error = new Error('checkout failed');
    const report = buildErrorReport(
      error,
      { order: { id: 'o-1', billing: { Email: 'ana@example.test', zip: '1000' } }, attempts: [{ phone: '555' }, 2] },
      { id: 42, email: 'ana@example.test', password: 'hunter2', SSN: '000-00-0000' },
    );
    expect(report).toEqual({
      message: 'checkout failed',
      stack: error.stack ?? null,
      context: { order: { id: 'o-1', billing: { Email: '[REDACTED]', zip: '1000' } }, attempts: [{ phone: '[REDACTED]' }, 2] },
      user: { id: 42, email: '[REDACTED]', password: '[REDACTED]', SSN: '[REDACTED]' },
    });
  });

  it('keeps a missing user as null and leaves other values alone', () => {
    const report = buildErrorReport(new Error('x'), { count: 0, flag: false, note: null });
    expect(report.user).toBeNull();
    expect(report.context).toEqual({ count: 0, flag: false, note: null });
  });

  it("never modifies the caller's objects", () => {
    const context = { customer: { email: 'keep@example.test' } };
    const user = { phone: '555' };
    buildErrorReport(new Error('x'), context, user);
    expect(context.customer.email).toBe('keep@example.test');
    expect(user.phone).toBe('555');
  });
});
