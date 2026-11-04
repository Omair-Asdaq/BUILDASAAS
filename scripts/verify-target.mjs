/** Refuse service-backed gates unless their database is explicitly designated as disposable. */
export function assertDisposableDbTarget(connectionString, optIn) {
  const message = 'Use explicitly disposable local services: set BUILDASAAS_DISPOSABLE_SERVICES=1 and DATABASE_URL to a loopback buildasaas_test_* database with no query parameters other than application_name';
  if (optIn !== '1' || typeof connectionString !== 'string') throw new Error(message);
  let parsed;
  try { parsed = new URL(connectionString); } catch { throw new Error(message); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      !/^\/buildasaas_test_[a-z0-9_]+$/.test(parsed.pathname) || parsed.hash !== '' ||
      [...parsed.searchParams.keys()].some((key) => key !== 'application_name') ||
      parsed.searchParams.getAll('application_name').length > 1) {
    throw new Error(message);
  }
}

/** Redis has no database name indicating ownership, so the operator must attest isolation. */
export function assertDisposableRedisTarget(connectionString, optIn) {
  const message = 'Use explicitly disposable local services: set BUILDASAAS_DISPOSABLE_SERVICES=1 and REDIS_URL to an isolated loopback Redis URL without query parameters';
  if (optIn !== '1' || typeof connectionString !== 'string') throw new Error(message);
  let parsed;
  try { parsed = new URL(connectionString); } catch { throw new Error(message); }
  if (!['redis:', 'rediss:'].includes(parsed.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      !/^\/(?:[0-9]+)?$/.test(parsed.pathname || '/') || parsed.search !== '' || parsed.hash !== '') {
    throw new Error(message);
  }
}
