import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createPool, PostgresEffectLedger, PostgresRunStore } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { InMemoryEffectLedger, InMemoryEventSink, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';
import { createBoundFinish, createBoundStart, loadDeliveryIdentityMode } from './bound-start.js';

// verify-db:requires BUILDASAAS_BOUND_START_FIXTURE=1
const url = process.env.DATABASE_URL ?? '';
const enabled = process.env.BUILDASAAS_BOUND_START_FIXTURE === '1';

describe.skipIf(!enabled)('bound run start with isolated PostgreSQL', () => {
  it('matches JSONB and queue atomically, retains identity, and refuses unsafe rows', async () => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('bound-start test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = createPool(url);
    const client = await pool.connect();
    try {
      await client.query(`CREATE TEMP TABLE run (
        id text PRIMARY KEY, kind text, actor text, product_id text, status text,
        dispatch_request jsonb, dispatch_options jsonb, dispatch_queue text, dispatch_fingerprint text,
        dispatch_attempted_at timestamptz, attempt integer, started_at timestamptz,
        cancel_requested_at timestamptz, finished_at timestamptz, reason text
      )`);
      await client.query(`CREATE TEMP TABLE event_log (
        seq bigserial PRIMARY KEY, actor text NOT NULL, type text NOT NULL, payload jsonb,
        prev_hash text NOT NULL, hash text NOT NULL, at timestamptz NOT NULL
      )`);
      await client.query('CREATE TEMP TABLE event_log_tip (id int PRIMARY KEY, seq bigint, hash text)');
      await client.query('CREATE TEMP TABLE stage_effect (run_id text, applied_at timestamptz)');
      const store = new PostgresRunStore({ query: client.query.bind(client), connect: () => Promise.resolve({
        query: client.query.bind(client), release: () => {},
      }) } as unknown as ConstructorParameters<typeof PostgresRunStore>[0]);
      const request = { runId: 'bound', actor: 'operator', kind: 'build', params: { longer: 1, a: 2 } };
      await store.requestNew({ runId: request.runId, kind: request.kind, actor: request.actor,
        dispatchRequest: request, dispatchQueue: 'queue-a' });
      expect(await store.startBound('bound', 'queue-a', { ...request, actor: 'altered' })).toBe('refused');
      expect(await store.startBound('bound', 'queue-b', request)).toBe('refused');
      let row = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['bound']);
      expect(row.rows[0]?.status).toBe('pending');
      const reordered = { kind: 'build', actor: 'operator', params: { a: 2, longer: 1 }, runId: 'bound' };
      expect(await store.startBound('bound', 'queue-a', reordered, 1)).toBe('started');
      expect(await store.startBound('bound', 'queue-a', request, 2)).toBe('started');
      expect(await store.startBound('bound', 'queue-a', { ...request, kind: 'altered' })).toBe('refused');
      const running = await client.query<{ status: string; attempt: number; dispatch_request: unknown }>(
        'SELECT status, attempt, dispatch_request FROM run WHERE id = $1', ['bound']);
      expect(running.rows[0]).toMatchObject({ status: 'running', attempt: 2, dispatch_request: request });
      await client.query("UPDATE run SET cancel_requested_at = now() WHERE id = 'bound'");
      expect(await store.startBound('bound', 'queue-a', request)).toBe('refused');
      row = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['bound']);
      expect(row.rows[0]?.status).toBe('running');
      await client.query("UPDATE run SET status = 'succeeded' WHERE id = 'bound'");
      expect(await store.startBound('bound', 'queue-a', request)).toBe('refused');
      await client.query("INSERT INTO run (id, status, dispatch_queue) VALUES ('legacy', 'running', 'queue-a')");
      expect(await store.startBound('legacy', 'queue-a', { runId: 'legacy' })).toBe('refused');
      await store.requestNew({ runId: 'cancelled', kind: 'build', actor: 'operator',
        dispatchRequest: { runId: 'cancelled' }, dispatchQueue: 'queue-a' });
      await client.query("UPDATE run SET cancel_requested_at = now() WHERE id = 'cancelled'");
      expect(await store.startBound('cancelled', 'queue-a', { runId: 'other' })).toBe('refused');
      await client.query("ALTER TABLE event_log ADD CONSTRAINT fixture_deny_cancel CHECK (type <> 'run.canceled')");
      await expect(store.startBound('cancelled', 'queue-a', { runId: 'cancelled' })).rejects.toThrow();
      row = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['cancelled']);
      expect(row.rows[0]?.status).toBe('pending');
      await client.query('ALTER TABLE event_log DROP CONSTRAINT fixture_deny_cancel');
      expect(await store.startBound('cancelled', 'queue-a', { runId: 'cancelled' })).toBe('canceled');
      const canceled = await client.query<{ status: string; started_at: Date | null; finished_at: Date | null }>(
        'SELECT status, started_at, finished_at FROM run WHERE id = $1', ['cancelled']);
      expect(canceled.rows[0]).toMatchObject({ status: 'canceled', started_at: null });
      expect(canceled.rows[0]?.finished_at).toBeInstanceOf(Date);
      expect(await store.startBound('cancelled', 'queue-a', { runId: 'cancelled' })).toBe('refused');
      const events = await client.query<{ type: string; payload: { runId: string } }>('SELECT type, payload FROM event_log');
      expect(events.rows).toMatchObject([{ type: 'run.canceled', payload: { runId: 'cancelled' } }]);
      expect(events.rows).toHaveLength(1);
      expect(await store.startBound('missing', 'queue-a', { runId: 'missing' })).toBe('refused');

      const finishRequest = { runId: 'finish', actor: 'operator', kind: 'build' };
      await store.requestNew({ runId: finishRequest.runId, kind: finishRequest.kind, actor: finishRequest.actor,
        dispatchRequest: finishRequest, dispatchQueue: 'queue-a' });
      expect(await store.startBound('finish', 'queue-a', finishRequest)).toBe('started');
      const finishInput = { runId: 'finish', queue: 'queue-a', request: finishRequest,
        status: 'succeeded' as const, attempt: 2 };
      await expect(store.finishBound({ ...finishInput, queue: 'queue-b' })).rejects.toThrow(/bound finish refused/);
      await expect(store.finishBound({ ...finishInput, request: { ...finishRequest, actor: 'other' } }))
        .rejects.toThrow(/bound finish refused/);
      await client.query("ALTER TABLE event_log ADD CONSTRAINT fixture_deny_finish CHECK (type <> 'run.finished')");
      await expect(store.finishBound(finishInput)).rejects.toThrow();
      row = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', ['finish']);
      expect(row.rows[0]?.status).toBe('running');
      await client.query('ALTER TABLE event_log DROP CONSTRAINT fixture_deny_finish');
      await store.finishBound(finishInput);
      await expect(store.finishBound(finishInput)).rejects.toThrow(/bound finish refused/);
      const finished = await client.query<{ status: string; dispatch_request: unknown }>(
        'SELECT status, dispatch_request FROM run WHERE id = $1', ['finish']);
      expect(finished.rows[0]).toMatchObject({ status: 'succeeded', dispatch_request: finishRequest });
      const finishEvents = await client.query<{ actor: string; payload: { runId: string; status: string; attempt: number } }>(
        "SELECT actor, payload FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", ['finish']);
      expect(finishEvents.rows).toEqual([{ actor: 'operator', payload: { runId: 'finish', status: 'succeeded', attempt: 2 } }]);

      // A cancellation committed after the executor's last read must prevent a success verdict.
      const racedRequest = { runId: 'finish-cancel-race', actor: 'operator', kind: 'build' };
      await store.requestNew({ runId: racedRequest.runId, kind: racedRequest.kind, actor: racedRequest.actor,
        dispatchRequest: racedRequest, dispatchQueue: 'queue-a' });
      expect(await store.startBound(racedRequest.runId, 'queue-a', racedRequest)).toBe('started');
      await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [racedRequest.runId]);
      const racedFinish = { runId: racedRequest.runId, queue: 'queue-a', request: racedRequest };
      await expect(store.finishBound({ ...racedFinish, status: 'succeeded' })).rejects.toThrow(/cancellation pending/);
      const racedRow = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [racedRequest.runId]);
      expect(racedRow.rows[0]?.status).toBe('running');
      await store.finishBound({ ...racedFinish, status: 'unresolved', reason: 'cancellation raced completion' });
      const racedEvents = await client.query<{ payload: { status: string } }>(
        "SELECT payload FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [racedRequest.runId]);
      expect(racedEvents.rows).toMatchObject([{ payload: { status: 'unresolved' } }]);

      // The default legacy finish must also reject success after cancellation is recorded.
      await store.requestNew({ runId: 'legacy-cancel-race', kind: 'build', actor: 'operator' });
      await store.start('legacy-cancel-race');
      await client.query("UPDATE run SET cancel_requested_at = now() WHERE id = 'legacy-cancel-race'");
      await expect(store.finish('legacy-cancel-race', 'succeeded')).rejects.toThrow(/cannot finish/);
      const legacyRaceState = await client.query<{ status: string }>(
        "SELECT status FROM run WHERE id = 'legacy-cancel-race'");
      expect(legacyRaceState.rows[0]?.status).toBe('running');
      await store.finish('legacy-cancel-race', 'unresolved', 'cancellation raced completion');
      const legacyJob: RunRequest = { runId: 'legacy-processor-race', actor: 'operator', kind: 'build',
        stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
      await store.requestNew({ runId: legacyJob.runId, kind: legacyJob.kind, actor: legacyJob.actor });
      const legacyExec = new RunExecutor({ tracer: new Tracer(), eventLog: new InMemoryEventSink(),
        runs: { start: (id, attempt) => store.start(id, attempt),
          cancelRequested: (id) => store.cancelRequested(id),
          finish: async (id, status, reason) => {
            if (status === 'succeeded') {
              await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [id]);
            }
            await store.finish(id, status, reason);
          } },
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => Promise.resolve({ detail: 'done' }) } } });
      await expect(buildProcessor(legacyExec)({ runId: legacyJob.runId, request: legacyJob })).rejects.toThrow(/cannot finish/);
      const legacyResult = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [legacyJob.runId]);
      expect(legacyResult.rows[0]?.status).toBe('unresolved');

      const atomicJob: RunRequest = { ...legacyJob, runId: 'legacy-atomic-processor' };
      await store.requestNew({ runId: atomicJob.runId, kind: atomicJob.kind, actor: atomicJob.actor });
      const atomicSink = new InMemoryEventSink();
      const atomicExec = new RunExecutor({ tracer: new Tracer(), runs: store, eventLog: atomicSink,
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => Promise.resolve({ detail: 'done' }) } },
        atomicFinish: (request, status, reason, attempt, preStart) => store.finishWithEvent({
          runId: request.runId, status, ...(reason === undefined ? {} : { reason }),
          ...(attempt === undefined ? {} : { attempt }), ...(preStart === undefined ? {} : { preStart }) }) });
      await client.query("ALTER TABLE event_log ADD CONSTRAINT deny_legacy_finish CHECK (type <> 'run.finished') NOT VALID");
      await expect(buildProcessor(atomicExec)({ runId: atomicJob.runId, request: atomicJob })).rejects.toThrow();
      const rolledBack = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [atomicJob.runId]);
      expect(rolledBack.rows[0]?.status).toBe('running');
      await client.query('ALTER TABLE event_log DROP CONSTRAINT deny_legacy_finish');
      await store.finishWithEvent({ runId: atomicJob.runId, status: 'unresolved', reason: 'fixture recovery' });
      const atomicEvents = await client.query<{ payload: { status: string } }>(
        "SELECT payload FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [atomicJob.runId]);
      expect(atomicEvents.rows).toMatchObject([{ payload: { status: 'unresolved' } }]);
      const atomicSuccess = { ...atomicJob, runId: 'legacy-atomic-success' };
      await store.requestNew({ runId: atomicSuccess.runId, kind: atomicSuccess.kind, actor: atomicSuccess.actor });
      await buildProcessor(atomicExec)({ runId: atomicSuccess.runId, request: atomicSuccess });
      const successEvents = await client.query<{ payload: { status: string } }>(
        "SELECT payload FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [atomicSuccess.runId]);
      expect(successEvents.rows).toMatchObject([{ payload: { status: 'succeeded' } }]);
      const scopeJob = { ...atomicJob, runId: 'legacy-atomic-scope', productId: 'untrusted-project' };
      await store.requestNew({ runId: scopeJob.runId, kind: scopeJob.kind, actor: scopeJob.actor });
      const scopeSink = new InMemoryEventSink();
      const scopeExec = new RunExecutor({ tracer: new Tracer(), runs: store, eventLog: scopeSink,
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        runProductOf: () => Promise.resolve('recorded-project'),
        handlers: { work: { run: () => Promise.reject(new Error('must not run')) } },
        atomicFinish: (request, status, reason, attempt, preStart) => store.finishWithEvent({
          runId: request.runId, status, ...(reason === undefined ? {} : { reason }),
          ...(attempt === undefined ? {} : { attempt }), ...(preStart === undefined ? {} : { preStart }) }) });
      await buildProcessor(scopeExec)({ runId: scopeJob.runId, request: scopeJob });
      expect(scopeSink.types()).toEqual(['run.started', 'run.scope_mismatch']);
      const scopeEvents = await client.query<{ payload: { status: string } }>(
        "SELECT payload FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [scopeJob.runId]);
      expect(scopeEvents.rows).toMatchObject([{ payload: { status: 'failed' } }]);
      const atomicCancel = { ...atomicJob, runId: 'legacy-atomic-cancel' };
      await store.requestNew({ runId: atomicCancel.runId, kind: atomicCancel.kind, actor: atomicCancel.actor });
      await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [atomicCancel.runId]);
      await buildProcessor(atomicExec)({ runId: atomicCancel.runId, request: atomicCancel });
      const preStartEvents = await client.query<{ payload: { status: string; stages: unknown[] } }>(
        "SELECT payload FROM event_log WHERE type = 'run.canceled' AND payload->>'runId' = $1", [atomicCancel.runId]);
      expect(preStartEvents.rows).toMatchObject([{ payload: { status: 'canceled', stages: [] } }]);
      const lateCancel = { ...atomicJob, runId: 'legacy-cancel-during-start' };
      await store.requestNew({ runId: lateCancel.runId, kind: lateCancel.kind, actor: lateCancel.actor });
      const lateSink = new InMemoryEventSink();
      const lateExec = new RunExecutor({ tracer: new Tracer(), eventLog: lateSink,
        runs: { cancelRequested: (id) => store.cancelRequested(id), finish: (id, status, reason) => store.finish(id, status, reason),
          start: async (id, attempt) => {
            await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [id]);
            await store.start(id, attempt);
          } },
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => Promise.reject(new Error('must not run')) } },
        atomicFinish: (request, status, reason, attempt, preStart) => store.finishWithEvent({
          runId: request.runId, status, ...(reason === undefined ? {} : { reason }),
          ...(attempt === undefined ? {} : { attempt }), ...(preStart === undefined ? {} : { preStart }) }) });
      await buildProcessor(lateExec)({ runId: lateCancel.runId, request: lateCancel }, undefined, 0, 1);
      const lateState = await client.query<{ status: string; started_at: Date | null }>(
        'SELECT status, started_at FROM run WHERE id = $1', [lateCancel.runId]);
      expect(lateState.rows).toEqual([{ status: 'canceled', started_at: null }]);
      expect(lateSink.types()).toEqual([]);
      const lateEvents = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM event_log WHERE type = 'run.canceled' AND payload->>'runId' = $1", [lateCancel.runId]);
      expect(lateEvents.rows[0]?.count).toBe(1);
      const alreadyRunning = { ...atomicJob, runId: 'legacy-canceled-running' };
      await store.requestNew({ runId: alreadyRunning.runId, kind: alreadyRunning.kind, actor: alreadyRunning.actor });
      await store.start(alreadyRunning.runId);
      await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [alreadyRunning.runId]);
      await expect(buildProcessor(atomicExec)({ runId: alreadyRunning.runId, request: alreadyRunning }))
        .rejects.toThrow(/atomic finish refused/);
      const stillRunning = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [alreadyRunning.runId]);
      expect(stillRunning.rows[0]?.status).toBe('running');
      const noCancelEvent = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM event_log WHERE type = 'run.canceled' AND payload->>'runId' = $1",
        [alreadyRunning.runId]);
      expect(noCancelEvent.rows[0]?.count).toBe(0);

      const queued: RunRequest = { runId: 'processor', actor: 'operator', kind: 'build',
        stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
      await store.requestNew({ runId: queued.runId, kind: queued.kind, actor: queued.actor,
        dispatchRequest: queued, dispatchQueue: 'queue-a' });
      const sink = new InMemoryEventSink();
      let calls = 0;
      const exec = new RunExecutor({ tracer: new Tracer(), runs: store, eventLog: sink,
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => { calls += 1; return Promise.resolve({ detail: 'done' }); } } },
        boundStart: createBoundStart(loadDeliveryIdentityMode({ WORKER_DELIVERY_IDENTITY: 'strict' }), store, 'queue-a')!,
        boundFinish: createBoundFinish('strict', store, 'queue-a')! });
      const processor = buildProcessor(exec);
      await expect(processor({ runId: queued.runId, request: { ...queued, actor: 'altered' } }))
        .rejects.toThrow(/delivery refused/);
      expect(calls).toBe(0);
      expect(sink.types()).toEqual([]);
      const before = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [queued.runId]);
      expect(before.rows[0]?.status).toBe('pending');
      await processor({ runId: queued.runId, request: queued });
      expect(calls).toBe(1);
      const after = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [queued.runId]);
      expect(after.rows[0]?.status).toBe('succeeded');
      expect(sink.types()).toEqual(['run.started', 'stage.succeeded']);
      const processorEvents = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [queued.runId]);
      expect(processorEvents.rows[0]?.count).toBe(1);
      const raceJob = { ...queued, runId: 'processor-cancel-race' };
      await store.requestNew({ runId: raceJob.runId, kind: raceJob.kind, actor: raceJob.actor,
        dispatchRequest: raceJob, dispatchQueue: 'queue-a' });
      const finish = createBoundFinish('strict', store, 'queue-a')!;
      const raceExec = new RunExecutor({ tracer: new Tracer(), runs: store, eventLog: new InMemoryEventSink(),
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => Promise.resolve({ detail: 'done' }) } },
        boundStart: createBoundStart('strict', store, 'queue-a')!,
        boundFinish: async (request, status, reason, attempt) => {
          if (status === 'succeeded') {
            await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [request.runId]);
          }
          await finish(request, status, reason, attempt);
        } });
      await expect(buildProcessor(raceExec)({ runId: raceJob.runId, request: raceJob })).rejects.toThrow(/bound finish refused/);
      const raceState = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [raceJob.runId]);
      expect(raceState.rows[0]?.status).toBe('unresolved');
      const raceEvents = await client.query<{ payload: { status: string } }>(
        "SELECT payload FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [raceJob.runId]);
      expect(raceEvents.rows).toMatchObject([{ payload: { status: 'unresolved' } }]);
      const retryRaceJob = { ...raceJob, runId: 'processor-cancel-retry' };
      await store.requestNew({ runId: retryRaceJob.runId, kind: retryRaceJob.kind, actor: retryRaceJob.actor,
        dispatchRequest: retryRaceJob, dispatchQueue: 'queue-a' });
      const retryProcessor = buildProcessor(raceExec);
      await expect(retryProcessor({ runId: retryRaceJob.runId, request: retryRaceJob }, undefined, 0, 2))
        .rejects.toThrow(/bound finish refused/);
      await expect(retryProcessor({ runId: retryRaceJob.runId, request: retryRaceJob }, undefined, 1, 2))
        .rejects.toThrow(/delivery refused/);
      const retryState = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [retryRaceJob.runId]);
      expect(retryState.rows[0]?.status).toBe('running');
      // The operator recovery API delegates to this store operation. A stopped-work attestation is
      // required; recording an unresolved verdict must not delete an unfinished effect claim.
      await client.query('INSERT INTO stage_effect (run_id, applied_at) VALUES ($1, NULL)', [retryRaceJob.runId]);
      const recovered = await store.resolveStalled(retryRaceJob.runId, {
        status: 'unresolved', reason: 'fixture work stopped; outcome unknown',
        evidence: { workStopped: true, reference: 'isolated-fixture' },
      }, (resolution) => ({ actor: 'operator', type: 'run.recovery_resolved', payload: resolution }));
      expect(recovered).toMatchObject({ outcome: 'resolved', status: 'unresolved', stalledEffects: 1 });
      const recoveryState = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [retryRaceJob.runId]);
      expect(recoveryState.rows[0]?.status).toBe('unresolved');
      const claims = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM stage_effect WHERE run_id = $1 AND applied_at IS NULL', [retryRaceJob.runId]);
      expect(claims.rows[0]?.count).toBe(1);
      const recoveryEvents = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM event_log WHERE type = 'run.recovery_resolved' AND payload->>'runId' = $1",
        [retryRaceJob.runId]);
      expect(recoveryEvents.rows[0]?.count).toBe(1);
      const canceledJob = { ...queued, runId: 'processor-canceled' };
      await store.requestNew({ runId: canceledJob.runId, kind: canceledJob.kind, actor: canceledJob.actor,
        dispatchRequest: canceledJob, dispatchQueue: 'queue-a' });
      await client.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [canceledJob.runId]);
      const countBeforeCancel = sink.types().length;
      await processor({ runId: canceledJob.runId, request: canceledJob });
      expect(calls).toBe(1);
      expect(sink.types()).toHaveLength(countBeforeCancel);
      const persistedCancel = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [canceledJob.runId]);
      expect(persistedCancel.rows[0]?.status).toBe('canceled');
      const cancelEvents = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM event_log WHERE type = 'run.canceled' AND payload->>'runId' = $1",
        [canceledJob.runId]);
      expect(cancelEvents.rows[0]?.count).toBe(1);
      const failingJob = { ...queued, runId: 'processor-event-failure' };
      await store.requestNew({ runId: failingJob.runId, kind: failingJob.kind, actor: failingJob.actor,
        dispatchRequest: failingJob, dispatchQueue: 'queue-a' });
      await client.query("ALTER TABLE event_log ADD CONSTRAINT fixture_deny_new_finish CHECK (type <> 'run.finished') NOT VALID");
      await expect(processor({ runId: failingJob.runId, request: failingJob })).rejects.toThrow();
      const failedWrite = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [failingJob.runId]);
      expect(failedWrite.rows[0]?.status).toBe('running');
      const failedEvents = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM event_log WHERE type = 'run.finished' AND payload->>'runId' = $1", [failingJob.runId]);
      expect(failedEvents.rows[0]?.count).toBe(0);
      await client.query('ALTER TABLE event_log DROP CONSTRAINT fixture_deny_new_finish');
      const snapshotJob: RunRequest = { runId: 'strict-snapshot', actor: 'operator', kind: 'build',
        stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
      await store.requestNew({ runId: snapshotJob.runId, kind: snapshotJob.kind, actor: snapshotJob.actor,
        dispatchRequest: snapshotJob, dispatchQueue: 'queue-a' });
      let snapshotCalls = 0;
      let alteredCalls = 0;
      const snapshotExec = new RunExecutor({ tracer: new Tracer(), runs: store, eventLog: new InMemoryEventSink(),
        policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
        effects: new InMemoryEffectLedger(), resolveProvenance: NO_PROVENANCE,
        handlers: { work: { run: () => { snapshotCalls += 1; return Promise.resolve({ detail: 'done' }); } },
          altered: { run: () => { alteredCalls += 1; return Promise.resolve({ detail: 'altered' }); } } },
        boundStart: async (request, attempt) => {
          const outcome = await store.startBound(request.runId, 'queue-a', request, attempt);
          // Simulate a caller changing its original object after the durable identity check.
          snapshotJob.actor = 'altered';
          snapshotJob.stages[0]!.key = 'altered';
          return outcome;
        },
        boundFinish: createBoundFinish('strict', store, 'queue-a')! });
      const snapshotProcessor = buildProcessor(snapshotExec);
      await snapshotProcessor({ runId: snapshotJob.runId, request: snapshotJob });
      expect(snapshotCalls).toBe(1);
      expect(alteredCalls).toBe(0);
      const snapshotState = await client.query<{ status: string }>('SELECT status FROM run WHERE id = $1', [snapshotJob.runId]);
      expect(snapshotState.rows[0]?.status).toBe('succeeded');
    } finally {
      client.release();
      await pool.end();
    }
  }, 20_000);

  it('rechecks locked changes and defers duplicate and crashed attempts', async () => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('bound-start test requires the dedicated loopback PostgreSQL fixture');
    }
    const schema = `audit_bound_${randomUUID().replaceAll('-', '')}`;
    const pool = createPool(url);
    const admin = await pool.connect();
    const held = await pool.connect();
    const worker = await pool.connect();
    let transactionOpen = false;
    let schemaCreated = false;
    let crashChildClosed = true;
    let pending: Promise<'started' | 'canceled' | 'refused'> | undefined;
    let releaseBody: () => void = () => {};
    let firstRun: Promise<void> | undefined;
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      schemaCreated = true;
      await admin.query(`CREATE TABLE ${schema}.run (
        id text PRIMARY KEY, actor text, status text, dispatch_request jsonb, dispatch_options jsonb, dispatch_queue text,
        dispatch_attempted_at timestamptz, attempt integer, started_at timestamptz,
        cancel_requested_at timestamptz, finished_at timestamptz, reason text
      )`);
      await admin.query(`CREATE TABLE ${schema}.event_log (
        seq bigserial PRIMARY KEY, actor text NOT NULL, type text NOT NULL, payload jsonb,
        prev_hash text NOT NULL, hash text NOT NULL, at timestamptz NOT NULL
      )`);
      await admin.query(`CREATE TABLE ${schema}.event_log_tip (id int PRIMARY KEY, seq bigint, hash text)`);
      await admin.query(`CREATE TABLE ${schema}.stage_effect (
        run_id text NOT NULL, stage_key text NOT NULL, effect_key text NOT NULL,
        detail text, owner_token text, applied_at timestamptz,
        PRIMARY KEY (run_id, stage_key, effect_key)
      )`);
      await held.query(`SET search_path TO ${schema}`);
      await worker.query(`SET search_path TO ${schema}`);
      await worker.query("SET statement_timeout = '5s'");
      const pid = await worker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const workerPid = pid.rows[0]?.pid;
      expect(workerPid).toBeDefined();
      const store = new PostgresRunStore({ query: worker.query.bind(worker), connect: () => Promise.resolve({
        query: worker.query.bind(worker), release: () => {},
      }) } as unknown as ConstructorParameters<typeof PostgresRunStore>[0]);
      for (const change of ['intent', 'cancel'] as const) {
        const request = { runId: change, actor: 'operator', kind: 'build' };
        await admin.query(`INSERT INTO ${schema}.run (id, status, dispatch_request, dispatch_queue)
          VALUES ($1, 'pending', $2::jsonb, 'queue-a')`, [change, JSON.stringify(request)]);
        await held.query('BEGIN');
        transactionOpen = true;
        if (change === 'intent') {
          await held.query('UPDATE run SET dispatch_request = $2::jsonb WHERE id = $1',
            [change, JSON.stringify({ ...request, actor: 'altered' })]);
        } else {
          await held.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [change]);
        }
        pending = store.startBound(change, 'queue-a', request);
        void pending.catch(() => {});
        let blocked = false;
        for (let i = 0; i < 100 && !blocked; i += 1) {
          const lock = await admin.query<{ blocked: boolean }>(
            'SELECT cardinality(pg_blocking_pids($1::integer)) > 0 AS blocked', [workerPid]);
          blocked = lock.rows[0]?.blocked === true;
          if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(blocked).toBe(true);
        await held.query('COMMIT');
        transactionOpen = false;
        expect(await pending).toBe(change === 'cancel' ? 'canceled' : 'refused');
        pending = undefined;
        const row = await admin.query<{ status: string }>(`SELECT status FROM ${schema}.run WHERE id = $1`, [change]);
        expect(row.rows[0]?.status).toBe(change === 'cancel' ? 'canceled' : 'pending');
      }
      const events = await admin.query<{ type: string; payload: { runId: string } }>(
        `SELECT type, payload FROM ${schema}.event_log`);
      expect(events.rows).toMatchObject([{ type: 'run.canceled', payload: { runId: 'cancel' } }]);
      expect(events.rows).toHaveLength(1);

      await admin.query(`INSERT INTO ${schema}.run (id, actor, status) VALUES ('legacy-start-race', 'operator', 'pending')`);
      await held.query('BEGIN');
      transactionOpen = true;
      await held.query("UPDATE run SET cancel_requested_at = now() WHERE id = 'legacy-start-race'");
      const legacyStartPending = store.start('legacy-start-race').then(() => null, (error: unknown) => error);
      let legacyStartBlocked = false;
      for (let i = 0; i < 100 && !legacyStartBlocked; i += 1) {
        const lock = await admin.query<{ blocked: boolean }>(
          'SELECT cardinality(pg_blocking_pids($1::integer)) > 0 AS blocked', [workerPid]);
        legacyStartBlocked = lock.rows[0]?.blocked === true;
        if (!legacyStartBlocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(legacyStartBlocked).toBe(true);
      await held.query('COMMIT');
      transactionOpen = false;
      const legacyStartError = await legacyStartPending;
      expect(legacyStartError).toBeInstanceOf(Error);
      expect((legacyStartError as Error).message).toMatch(/cannot start/);
      const legacyStartState = await admin.query<{ status: string; started_at: Date | null }>(
        `SELECT status, started_at FROM ${schema}.run WHERE id = 'legacy-start-race'`);
      expect(legacyStartState.rows).toEqual([{ status: 'pending', started_at: null }]);

      // Hold an uncommitted cancellation in a different session while the finish UPDATE waits.
      // Once the cancellation commits, PostgreSQL must re-evaluate the success predicate.
      const finishRace = { runId: 'finish-lock-race', actor: 'operator', kind: 'build' };
      await admin.query(`INSERT INTO ${schema}.run (id, actor, status, dispatch_request, dispatch_queue)
        VALUES ($1, 'operator', 'running', $2::jsonb, 'queue-a')`,
      [finishRace.runId, JSON.stringify(finishRace)]);
      await held.query('BEGIN');
      transactionOpen = true;
      await held.query('UPDATE run SET cancel_requested_at = now() WHERE id = $1', [finishRace.runId]);
      const finishPending = store.finishBound({ runId: finishRace.runId, queue: 'queue-a',
        request: finishRace, status: 'succeeded' });
      // Attach immediately so a timeout or unexpected early rejection cannot become unhandled.
      const finishResult = finishPending.then(() => null, (error: unknown) => error);
      let finishBlocked = false;
      for (let i = 0; i < 100 && !finishBlocked; i += 1) {
        const lock = await admin.query<{ blocked: boolean }>(
          'SELECT cardinality(pg_blocking_pids($1::integer)) > 0 AS blocked', [workerPid]);
        finishBlocked = lock.rows[0]?.blocked === true;
        if (!finishBlocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(finishBlocked).toBe(true);
      await held.query('COMMIT');
      transactionOpen = false;
      expect(await finishResult).toBeInstanceOf(Error);
      expect((await finishResult as Error).message).toMatch(/bound finish refused/);
      const finishRaceState = await admin.query<{ status: string; canceled: boolean }>(
        `SELECT status, cancel_requested_at IS NOT NULL AS canceled FROM ${schema}.run WHERE id = $1`,
        [finishRace.runId]);
      expect(finishRaceState.rows).toEqual([{ status: 'running', canceled: true }]);
      const finishRaceEvents = await admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${schema}.event_log WHERE payload->>'runId' = $1`, [finishRace.runId]);
      expect(finishRaceEvents.rows[0]?.count).toBe(0);

      await admin.query(`INSERT INTO ${schema}.run (id, actor, status) VALUES ('legacy-finish-lock', 'operator', 'running')`);
      await held.query('BEGIN');
      transactionOpen = true;
      await held.query("UPDATE run SET cancel_requested_at = now() WHERE id = 'legacy-finish-lock'");
      const legacyPending = store.finish('legacy-finish-lock', 'succeeded').then(() => null, (error: unknown) => error);
      let legacyBlocked = false;
      for (let i = 0; i < 100 && !legacyBlocked; i += 1) {
        const lock = await admin.query<{ blocked: boolean }>(
          'SELECT cardinality(pg_blocking_pids($1::integer)) > 0 AS blocked', [workerPid]);
        legacyBlocked = lock.rows[0]?.blocked === true;
        if (!legacyBlocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(legacyBlocked).toBe(true);
      await held.query('COMMIT');
      transactionOpen = false;
      const legacyError = await legacyPending;
      expect(legacyError).toBeInstanceOf(Error);
      expect((legacyError as Error).message).toMatch(/cannot finish/);
      const legacyState = await admin.query<{ status: string }>(
        `SELECT status FROM ${schema}.run WHERE id = 'legacy-finish-lock'`);
      expect(legacyState.rows[0]?.status).toBe('running');

      await admin.query(`INSERT INTO ${schema}.run (id, actor, status, cancel_requested_at)
        VALUES ('prestart-lock-race', 'operator', 'pending', now())`);
      await held.query('BEGIN');
      transactionOpen = true;
      await held.query("UPDATE run SET status = 'running' WHERE id = 'prestart-lock-race'");
      const preStartPending = store.finishWithEvent({ runId: 'prestart-lock-race', status: 'canceled',
        reason: 'no work started', preStart: true }).then(() => null, (error: unknown) => error);
      let preStartBlocked = false;
      for (let i = 0; i < 100 && !preStartBlocked; i += 1) {
        const lock = await admin.query<{ blocked: boolean }>(
          'SELECT cardinality(pg_blocking_pids($1::integer)) > 0 AS blocked', [workerPid]);
        preStartBlocked = lock.rows[0]?.blocked === true;
        if (!preStartBlocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(preStartBlocked).toBe(true);
      await held.query('COMMIT');
      transactionOpen = false;
      const preStartError = await preStartPending;
      expect(preStartError).toBeInstanceOf(Error);
      expect((preStartError as Error).message).toMatch(/atomic finish refused/);
      const preStartState = await admin.query<{ status: string }>(
        `SELECT status FROM ${schema}.run WHERE id = 'prestart-lock-race'`);
      expect(preStartState.rows[0]?.status).toBe('running');
      const preStartEvents = await admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${schema}.event_log WHERE payload->>'runId' = 'prestart-lock-race'`);
      expect(preStartEvents.rows[0]?.count).toBe(0);

      const request: RunRequest = { runId: 'duplicate', actor: 'operator', kind: 'build',
        stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
      await admin.query(`INSERT INTO ${schema}.run (id, actor, status, dispatch_request, dispatch_queue)
        VALUES ('duplicate', 'operator', 'pending', $1::jsonb, 'queue-a')`, [JSON.stringify(request)]);
      let entered!: () => void;
      const hasEntered = new Promise<void>((resolve) => { entered = resolve; });
      const hold = new Promise<void>((resolve) => { releaseBody = resolve; });
      let calls = 0;
      const firstPool = { query: held.query.bind(held), connect: () => Promise.resolve({
        query: held.query.bind(held), release: () => {},
      }) } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
      const secondPool = { query: worker.query.bind(worker), connect: () => Promise.resolve({
        query: worker.query.bind(worker), release: () => {},
      }) } as unknown as ConstructorParameters<typeof PostgresRunStore>[0];
      const makeProcessor = (fixturePool: typeof firstPool, eventsSink: InMemoryEventSink) => {
        const runs = new PostgresRunStore(fixturePool);
        return buildProcessor(new RunExecutor({ tracer: new Tracer(), runs, eventLog: eventsSink,
          policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
          effects: new PostgresEffectLedger(fixturePool), resolveProvenance: NO_PROVENANCE,
          handlers: { work: { run: async () => { calls += 1; entered(); await hold; return { detail: 'done' }; } } },
          boundStart: (input, attempt) => runs.startBound(input.runId, 'queue-a', input, attempt),
          boundFinish: createBoundFinish('strict', runs, 'queue-a')! }));
      };
      const firstEvents = new InMemoryEventSink();
      const secondEvents = new InMemoryEventSink();
      firstRun = makeProcessor(firstPool, firstEvents)({ runId: request.runId, request });
      void firstRun.catch(() => {});
      let entryTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([hasEntered, new Promise<void>((_, reject) => {
          entryTimer = setTimeout(() => reject(new Error('fixture handler did not start')), 5_000);
        })]);
      } finally {
        if (entryTimer !== undefined) clearTimeout(entryTimer);
      }
      await makeProcessor(secondPool, secondEvents)({ runId: request.runId, request });
      expect(calls).toBe(1);
      expect(secondEvents.types()).toContain('run.deferred');
      let duplicate = await admin.query<{ status: string }>(`SELECT status FROM ${schema}.run WHERE id = 'duplicate'`);
      expect(duplicate.rows[0]?.status).toBe('running');
      releaseBody();
      releaseBody = () => {};
      await firstRun;
      firstRun = undefined;
      duplicate = await admin.query<{ status: string }>(`SELECT status FROM ${schema}.run WHERE id = 'duplicate'`);
      expect(duplicate.rows[0]?.status).toBe('succeeded');
      const applied = await admin.query<{ applied: boolean }>(
        `SELECT applied_at IS NOT NULL AS applied FROM ${schema}.stage_effect WHERE run_id = 'duplicate'`);
      expect(applied.rows).toEqual([{ applied: true }]);

      const crashRequest: RunRequest = { runId: 'crash', actor: 'operator', kind: 'build',
        stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
      await admin.query(`INSERT INTO ${schema}.run (id, status, dispatch_request, dispatch_queue)
        VALUES ('crash', 'pending', $1::jsonb, 'queue-a')`, [JSON.stringify(crashRequest)]);
      const script = `
        import { createPool, PostgresEffectLedger, PostgresRunStore } from '@buildasaas/memory';
        import { Tracer } from '@buildasaas/observability';
        import { InMemoryEventSink, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
        const pool = createPool(process.env.DATABASE_URL);
        const runs = new PostgresRunStore(pool);
        const executor = new RunExecutor({ tracer: new Tracer(), runs, eventLog: new InMemoryEventSink(),
          policy: { authorize: () => ({ result: 'allow', reason: 'fixture', at: 'now' }) },
          effects: new PostgresEffectLedger(pool), resolveProvenance: NO_PROVENANCE,
          handlers: { work: { run: () => { process.stdout.write('FIXTURE_BODY_ENTERED\\n');
            return new Promise(() => { setInterval(() => {}, 1000); }); } } },
          boundStart: (input, attempt) => runs.startBound(input.runId, 'queue-a', input, attempt) });
        await executor.execute(JSON.parse(process.env.AUDIT_REQUEST));
      `;
      const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
        cwd: process.cwd(), windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_URL: url,
          PGOPTIONS: `-c search_path=${schema}`, AUDIT_REQUEST: JSON.stringify(crashRequest) },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      crashChildClosed = false;
      const exited = new Promise<void>((resolve) => { child.once('close', () => { crashChildClosed = true; resolve(); }); });
      const waitForExit = async (): Promise<void> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([exited, new Promise<void>((_, reject) => {
            timer = setTimeout(() => reject(new Error('crash fixture process did not exit; schema retained')), 5_000);
          })]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      };
      const enteredCrash = new Promise<void>((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error('crash fixture did not enter the stage')), 8_000);
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString('utf8');
          if (output.includes('FIXTURE_BODY_ENTERED')) { clearTimeout(timer); resolve(); }
        });
        child.once('error', (error) => { clearTimeout(timer); reject(error); });
        child.once('close', (code) => { clearTimeout(timer); reject(new Error(`crash fixture exited before entry (${String(code)})`)); });
      });
      try {
        await enteredCrash;
        expect(child.kill()).toBe(true);
        await waitForExit();
        const retryEvents = new InMemoryEventSink();
        await makeProcessor(secondPool, retryEvents)({ runId: crashRequest.runId, request: crashRequest });
        expect(calls).toBe(1);
        expect(retryEvents.types()).toContain('run.deferred');
        const crashRow = await admin.query<{ status: string }>(`SELECT status FROM ${schema}.run WHERE id = 'crash'`);
        const crashEffect = await admin.query<{ applied: boolean }>(
          `SELECT applied_at IS NOT NULL AS applied FROM ${schema}.stage_effect WHERE run_id = 'crash'`);
        expect(crashRow.rows[0]?.status).toBe('running');
        expect(crashEffect.rows).toEqual([{ applied: false }]);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await waitForExit();
      }
    } finally {
      if (transactionOpen) await held.query('ROLLBACK');
      if (pending !== undefined) await pending.catch(() => 'refused');
      releaseBody();
      if (firstRun !== undefined) await firstRun.catch(() => {});
      try {
        // Drop only a unique schema whose creation by this test actually succeeded.
        if (schemaCreated && crashChildClosed) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      } finally {
        worker.release();
        held.release();
        admin.release();
        await pool.end();
      }
    }
  }, 30_000);
});
