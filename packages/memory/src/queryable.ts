import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

/**
 * The slice of `pg` a store needs. Both `Pool` and `PoolClient` satisfy it, so a store can run
 * standalone or inside the transaction a phase write owns.
 */
export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

export type TransactionClient = PoolClient;

/** Runs `fn` in one transaction on a dedicated client, rolling back on any throw. */
export async function withTransaction<T>(
  pool: Pool,
  fn: (client: TransactionClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
