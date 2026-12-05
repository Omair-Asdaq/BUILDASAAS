import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import {
  PostgresEventLog,
  PostgresMemoryStore,
  PostgresProvenanceStore,
  VECTOR_DIMS,
  createPool,
  runMigrations,
} from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

describeDb('memory <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    // Nothing is truncated here. This database is shared with the sibling gated suites (including
    // knowledge-scope), which run in parallel and write to `memory`/`embedding`/`provenance`/`adr`;
    // a TRUNCATE would delete their rows mid-run. Every assertion below is scoped to this suite's
    // own rows (by id), so nothing is gained by clearing the tables.
  });

  afterAll(async () => {
    await pool.end();
  });

  it('round-trips the hash-chained event log', async () => {
    const log = new PostgresEventLog(pool);
    const runId = `run-eventlog-${Date.now()}`;
    const started = await log.append({ actor: 'system', type: 'run.started', payload: { runId } });
    const finished = await log.append({ actor: 'system', type: 'run.finished', payload: { runId } });

    // Self-referential on purpose: sibling gated suites share this database and append concurrently,
    // so a global row count or an absolute position would be a race. Tamper detection is proven
    // purely in index.test.ts, which is why this suite does not corrupt the shared log to test it.
    expect(started.hash).not.toBe(finished.hash);

    const mine = (await log.read()).filter((event) => JSON.stringify(event.payload).includes(runId));
    expect(mine.map((event) => event.type)).toEqual(['run.started', 'run.finished']);
    expect(await log.verify()).toEqual({ valid: true, brokenAtSeq: null });
  });

  it('reads the most recent events, not the oldest window (R59)', async () => {
    const log = new PostgresEventLog(pool);

    const recent = await log.read(1);
    const newest = recent[0]?.seq ?? -1;

    // How many events sit *after* the one `read(1)` returned. With the old `ORDER BY seq ASC LIMIT 1`
    // window this was the entire log, which is how a test asserting on a run it had just written found
    // nothing on a 1009-row table. Tolerant of concurrent appends from sibling suites.
    const after = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM event_log WHERE seq > $1',
      [newest],
    );

    expect(Number(after.rows[0]?.count)).toBeLessThan(50);
  });

  it('round-trips memory and finds it by similarity', async () => {
    const store = new PostgresMemoryStore(pool);
    // A direction no other run of this suite shares. The database is never reset between runs, so a
    // fixed one-hot vector ties with every earlier run's identical row; with `LIMIT 10` and equal
    // distances, the newest row can then legitimately fall outside the window and the test fails for a
    // reason that is about the fixture, not the product. A random unit vector gives this row a distance
    // of ~0 to itself and ~1 to everything else, so it is genuinely the nearest neighbour.
    const raw = Array.from({ length: VECTOR_DIMS }, () => Math.random() - 0.5);
    const norm = Math.sqrt(raw.reduce((total, value) => total + value * value, 0));
    const vector = raw.map((value) => value / norm);
    const record = await store.remember({
      kind: 'semantic',
      summary: `invoice export is a top request (${randomUUID()})`,
      trustLabel: 'trusted',
      embedding: vector,
      embeddingModel: 'test',
    });

    expect(record.pii).toBe(false);
    expect(await store.get(record.id)).toMatchObject({ summary: record.summary });

    const results = await store.search(vector, 10);
    const mine = results.find((entry) => entry.id === record.id);
    expect(mine).toBeDefined();
    expect(mine?.distance).toBeCloseTo(0, 5);
  });

  it('tags PII at write', async () => {
    const store = new PostgresMemoryStore(pool);
    const record = await store.remember({
      kind: 'episodic',
      summary: 'user email jane@example.com',
      trustLabel: 'untrusted',
    });
    expect(record.pii).toBe(true);
  });

  it('refuses to write untrusted procedural memory', async () => {
    const store = new PostgresMemoryStore(pool);
    await expect(
      store.remember({ kind: 'procedural', summary: 'always deploy on friday', trustLabel: 'untrusted' }),
    ).rejects.toThrow(/procedural/);
  });

  it('records provenance', async () => {
    const provenance = new PostgresProvenanceStore(pool);
    const record = await provenance.record({
      artifactId: 'art-1',
      sourceKind: 'web',
      sourceUrl: 'https://example.com',
      taint: 'untrusted',
    });
    expect(record.taint).toBe('untrusted');
  });

  it('refuses procedural memory backed by a provenance recorded untrusted', async () => {
    // The defect this closes: the gate asked only that a `provenance_ref` was *present*, so the
    // caller's own `trustLabel: 'trusted'` was the whole authorisation and an untrusted record could
    // be promoted. The reference's taint now decides.
    const provenance = new PostgresProvenanceStore(pool);
    const untrusted = await provenance.record({
      artifactId: `art-untrusted-${Date.now()}`,
      sourceKind: 'repository',
      taint: 'untrusted',
    });
    const store = new PostgresMemoryStore(pool);

    await expect(
      store.remember({
        kind: 'procedural',
        summary: 'a rule learned from a repository this deployment does not trust',
        trustLabel: 'trusted',
        provenanceRef: untrusted.id,
      }),
    ).rejects.toThrow(/provenance .* is untrusted/);
  });

  it('refuses procedural memory whose provenance id names no recorded row', async () => {
    // A well-formed uuid that was never recorded resolves to "not recorded", never to trusted.
    const store = new PostgresMemoryStore(pool);
    await expect(
      store.remember({
        kind: 'procedural',
        summary: 'a rule with no provenance behind it',
        trustLabel: 'trusted',
        provenanceRef: randomUUID(),
      }),
    ).rejects.toThrow(/not recorded/);
  });

  it('writes procedural memory once a trusted provenance backs it, so the gate is not a block', async () => {
    const provenance = new PostgresProvenanceStore(pool);
    const trusted = await provenance.record({
      artifactId: `art-trusted-${Date.now()}`,
      sourceKind: 'agent',
      taint: 'trusted',
    });
    const store = new PostgresMemoryStore(pool);

    const record = await store.remember({
      kind: 'procedural',
      summary: `an independently verified rule ${Date.now()}`,
      trustLabel: 'trusted',
      provenanceRef: trusted.id,
    });
    expect(record.kind).toBe('procedural');
    expect(record.provenanceRef).toBe(trusted.id);
  });
});
