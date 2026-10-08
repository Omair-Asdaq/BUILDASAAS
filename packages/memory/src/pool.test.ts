import { describe, expect, it } from 'vitest';

import { createPool } from './pool.js';

/**
 * R54. An idle client whose connection drops emits `'error'`, and an EventEmitter with no `'error'`
 * listener throws — which terminated the worker process on a database restart and left its job
 * stranded. The end-to-end behaviour was reproduced against real Postgres (the process exited); this
 * pins the mechanism without needing a server.
 */
describe('postgres pool error handling', () => {
  it("registers an 'error' listener, so a dropped connection cannot throw", async () => {
    const pool = createPool('postgres://localhost:5432/never-connected');
    try {
      expect(pool.listenerCount('error')).toBe(1);
      expect(() => {
        pool.emit('error', new Error('terminating connection due to administrator command'));
      }).not.toThrow();
    } finally {
      await pool.end();
    }
  });

  it('routes the reason to a caller-supplied handler', async () => {
    const seen: string[] = [];
    const pool = createPool('postgres://localhost:5432/never-connected', {
      onError: (error) => seen.push(error.message),
    });
    try {
      pool.emit('error', new Error('boom'));
      expect(seen).toEqual(['boom']);
    } finally {
      await pool.end();
    }
  });
});
