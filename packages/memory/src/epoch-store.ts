import type { Pool } from 'pg';

/**
 * The build epoch recorded in `worker_epoch` (migration `0020_worker_epoch`).
 *
 * A rolling deploy across `0019_effect_claim_owner` is not safe on its own: an old worker's
 * `complete`/`release` ignores `owner_token`, so it could finish a claim a newer worker owns. The
 * worker therefore checks the queue for other live consumers before it starts consuming, and this
 * table is what limits that check to the migration window instead of every boot — otherwise a second
 * replica could never start.
 */
export class PostgresEpochStore {
  constructor(private readonly pool: Pool) {}

  /** The epoch recorded by the last worker build that crossed the boundary, or null. */
  async current(): Promise<string | null> {
    const rows = await this.pool.query<{ epoch: string }>(
      'SELECT epoch FROM worker_epoch WHERE id = 1',
    );
    return rows.rows[0]?.epoch ?? null;
  }

  /**
   * Records this build's epoch. `changed` is false when the stored epoch already matched, so a caller
   * can tell "we crossed the boundary" from "we were already here".
   */
  async adopt(epoch: string): Promise<{ previous: string | null; changed: boolean }> {
    if (typeof epoch !== 'string' || epoch.trim() === '') {
      throw new Error('worker epoch must be a non-empty string');
    }
    const previous = await this.current();
    if (previous === epoch) {
      return { previous, changed: false };
    }
    await this.pool.query(
      `INSERT INTO worker_epoch (id, epoch, upgraded_at) VALUES (1, $1, now())
       ON CONFLICT (id) DO UPDATE SET epoch = EXCLUDED.epoch, upgraded_at = now()
       WHERE worker_epoch.epoch <> EXCLUDED.epoch`,
      [epoch],
    );
    return { previous, changed: true };
  }
}
