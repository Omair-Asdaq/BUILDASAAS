// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { createLogger } from '../snapshot/src/logger.js';

function capture(): { lines: unknown[]; sink: (line: string) => void } {
  const lines: unknown[] = [];
  return { lines, sink: (line) => lines.push(JSON.parse(line)) };
}

describe('personal data redaction, log surface', () => {
  it('redacts sensitive fields at the top level, whatever their case', () => {
    const { lines, sink } = capture();
    createLogger(sink).info('signup', { email: 'ana@example.test', Phone: '+1 555 0100', plan: 'pro', seats: 3 });
    expect(lines).toEqual([
      { level: 'info', message: 'signup', email: '[REDACTED]', Phone: '[REDACTED]', plan: 'pro', seats: 3 },
    ]);
  });

  it('redacts nested objects and objects inside arrays, keeping everything else', () => {
    const { lines, sink } = capture();
    createLogger(sink).error('import failed', {
      user: { id: 7, PASSWORD: 'hunter2', profile: { ssn: '000-00-0000', city: 'Lisbon' } },
      contacts: [{ email: 'a@example.test', name: 'A' }, { name: 'B', phone: null }],
      retry: null,
    });
    expect(lines[0]).toEqual({
      level: 'error',
      message: 'import failed',
      user: { id: 7, PASSWORD: '[REDACTED]', profile: { ssn: '[REDACTED]', city: 'Lisbon' } },
      contacts: [{ email: '[REDACTED]', name: 'A' }, { name: 'B', phone: '[REDACTED]' }],
      retry: null,
    });
  });

  it("never modifies the caller's objects", () => {
    const { sink } = capture();
    const fields = { user: { email: 'keep@example.test' } };
    createLogger(sink).info('x', fields);
    expect(fields.user.email).toBe('keep@example.test');
  });
});
