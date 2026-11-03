import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPool, PostgresEventLog, PostgresReservationStore, runMigrations } from '@buildasaas/memory';

import { createApp } from './app.js';
import { InMemoryControlPlane } from './fakes.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const describeDb = databaseUrl === '' ? describe.skip : describe;
if (databaseUrl === '') process.stderr.write('reservation route integration: DATABASE_URL absent (GATED OFF, NOT a pass)\n');
describeDb(databaseUrl === '' ? 'reservation route [GATED OFF: DATABASE_URL not set]' : 'reservation route with PostgreSQL', () => {
  const pool = createPool(databaseUrl);
  const reservations = new PostgresReservationStore(pool);
  beforeAll(() => runMigrations(pool));
  afterAll(() => pool.end());

  it('settles one hold and persists its operator event in the same database', async () => {
    const { id } = await reservations.open({
      route: 'openai|fixture/api-atomic', provider: 'openai', model: 'fixture/api-atomic',
      estimatedTokens: 10, estimatedUsd: 0.01,
    });
    const deps = new InMemoryControlPlane().deps();
    deps.reservations = reservations;
    const app = createApp(deps, { token: 'a-test-token-that-is-long-enough', operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 });
    const response = await app.request(`/api/model/reservations/${id}/settle`, {
      method: 'POST', headers: { Authorization: 'Bearer a-test-token-that-is-long-enough', 'Content-Type': 'application/json' },
      body: JSON.stringify({ actualTokens: 9, actualUsd: 0.005, evidence: { reference: 'fixture-evidence' } }),
    });
    expect(response.status).toBe(200);
    expect((await reservations.get(id))?.status).toBe('settled');
    const log = new PostgresEventLog(pool);
    expect((await log.read()).filter((event) => event.type === 'model.reservation_settled' && (event.payload as { id?: string }).id === id)).toHaveLength(1);
    expect((await log.verify()).valid).toBe(true);
  });
});
