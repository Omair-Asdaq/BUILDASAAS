import { describe, expect, it } from 'vitest';

import { describeError } from './errors.js';

describe('describeError', () => {
  it('uses an ordinary error message', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
  });

  it('unwraps an AggregateError, whose own message is empty (F6)', () => {
    const aggregate = new AggregateError(
      [new Error('connect ECONNREFUSED 127.0.0.1:5432')],
      '',
    );

    // The reason `error.message` printed nothing at all when the database was unreachable.
    expect(aggregate.message).toBe('');
    expect(describeError(aggregate)).toBe('connect ECONNREFUSED 127.0.0.1:5432');
  });

  it('joins nested reasons and skips empty ones', () => {
    const aggregate = new AggregateError(
      [new Error('first'), new AggregateError([new Error('second')], '')],
      '',
    );

    expect(describeError(aggregate)).toBe('first; second');
  });

  it('falls back to a string for a value that is not an error', () => {
    expect(describeError('plain')).toBe('plain');
    expect(describeError(undefined)).toBe('undefined');
  });
});
