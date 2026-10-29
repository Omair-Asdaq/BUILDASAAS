import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { PostgresRunStore } from './run-store.js';

describe('PostgresRunStore start boundary', () => {
  it('refuses a start when the guarded update matched no run', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 0 });
    const runs = new PostgresRunStore({ query } as unknown as Pool);

    await expect(runs.start('terminal')).rejects.toThrow(/cannot start/i);
    expect(query.mock.calls[0]?.[0]).toContain("status IN ('pending', 'running')");
  });

  it('accepts a start when the guarded update succeeds', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1 });
    const runs = new PostgresRunStore({ query } as unknown as Pool);

    await expect(runs.start('pending')).resolves.toBeUndefined();
  });
});
