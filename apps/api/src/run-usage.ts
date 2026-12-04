import type { Pool } from 'pg';

/**
 * Model spend per run, read from the `model.usage` events the worker appends.
 *
 * One statement for every run asked for, not one per run: the Projects list would otherwise issue a
 * query per row. A run with no `model.usage` event maps to `null` — no usage recorded is not a spend
 * of zero, and reporting it as 0 would understate the total.
 */
export class PostgresRunUsage {
  constructor(private readonly pool: Pool) {}

  async costs(runIds: readonly string[]): Promise<Map<string, number | null>> {
    const costs = new Map<string, number | null>();
    if (runIds.length === 0) {
      return costs;
    }
    const result = await this.pool.query<{ run_id: string; cost: string | null; calls: string }>(
      // `SUM` ignores a NULL `costUsd`, so the row also carries the call count: when it is greater than
      // zero but the sum is null, every call's cost went unreported and the total stands as unknown.
      `SELECT payload->>'runId' AS run_id,
              SUM((payload->>'costUsd')::numeric) AS cost,
              COUNT((payload->>'costUsd')::numeric) AS calls
         FROM event_log
        WHERE type = 'model.usage'
          AND payload->>'runId' = ANY($1::text[])
        GROUP BY payload->>'runId'`,
      [[...runIds]],
    );
    for (const row of result.rows) {
      const reported = Number(row.calls);
      const cost = row.cost === null ? null : Number(row.cost);
      costs.set(row.run_id, reported > 0 && cost !== null && Number.isFinite(cost) ? cost : null);
    }
    return costs;
  }
}
