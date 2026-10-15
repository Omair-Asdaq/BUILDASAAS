import pg from 'pg';

export interface PoolOptions {
  /** Records an error from an idle client. Defaults to writing the reason to stderr. */
  onError?: (error: Error) => void;
}

/**
 * Creates a connection pool for the knowledge plane.
 *
 * An idle client whose server connection is dropped emits `'error'`, and an EventEmitter with no
 * listener for `'error'` *throws* — so a database restart or failover terminated the worker process
 * outright, leaving its job stranded with no owner (audit R54). A dropped connection is an
 * operational event to record, not a reason to die.
 */
export function createPool(databaseUrl: string, options: PoolOptions = {}): pg.Pool {
  // Explicit bounds. Defaults leave `connectionTimeoutMillis` at 0 (wait forever for a connection when
  // the database is unreachable) and cap idle clients only by process-wide defaults; an unreachable
  // database would make every caller hang rather than fail. These are generous but finite.
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  const onError =
    options.onError ??
    ((error: Error) => {
      process.stderr.write(`postgres pool: ${error.message}\n`);
    });
  pool.on('error', onError);
  return pool;
}

/**
 * The Postgres DSN, required. A service that cannot reach its database must refuse to start rather
 * than come up and silently do nothing.
 */
export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.DATABASE_URL ?? '').trim();
  if (url === '') {
    throw new Error('DATABASE_URL is required (postgres DSN, e.g. postgres://user:pass@host:5432/db)');
  }
  return url;
}
