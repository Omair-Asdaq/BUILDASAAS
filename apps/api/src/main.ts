import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serve } from '@hono/node-server';
import type { ServerType } from '@hono/node-server';

import {
  PostgresAlertStore,
  PostgresApprovalStore,
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresReservationStore,
  PostgresRunStore,
  createPool,
  loadDatabaseUrl,
  runMigrations,
} from '@buildasaas/memory';
import { describeError } from '@buildasaas/observability';
import { loadQueueConfig, startRun } from '@buildasaas/orchestrator';
import type { RunRequest } from '@buildasaas/runtime';
import { BullMqEngine, WORKFLOW_QUEUE, loadRedisUrl } from '@buildasaas/workflow';

import { createApp } from './app.js';
import { loadApiConfig } from './config.js';

export interface ApiRuntime {
  readonly server: ServerType;
  readonly port: number;
  close(): Promise<void>;
}

/**
 * Validates every configuration first, then connects, migrates and listens. A failure after the pool
 * opens closes what was opened, so a refused boot leaves no connection holding the process alive.
 */
export async function bootstrapApi(env: NodeJS.ProcessEnv = process.env): Promise<ApiRuntime> {
  const config = loadApiConfig(env);
  const databaseUrl = loadDatabaseUrl(env);
  const redisUrl = loadRedisUrl(env);
  const queueConfig = loadQueueConfig(env);

  const pool = createPool(databaseUrl);
  let engine: BullMqEngine<RunRequest> | undefined;
  try {
    await runMigrations(pool, { effectEpochDrainAcknowledged: env.MIGRATION_EFFECT_EPOCH_DRAINED === '1' });
    const runs = new PostgresRunStore(pool);
    const events = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    engine = new BullMqEngine<RunRequest>(redisUrl, WORKFLOW_QUEUE, queueConfig, {
      resolveRunStatus: (runId) => runs.statusOf(runId),
    });
    const queue = engine;
    const app = createApp(
      {
        runs,
        startRun: (request) => startRun(queue, runs, request),
        events,
        audit: events,
        approvals: new PostgresApprovalStore(pool),
        killSwitch: new PostgresKillSwitchStore(pool),
        alerts: new PostgresAlertStore(pool),
        // Stalled claims and hand-set verdicts: the same store that holds the run's truth.
        recovery: {
          listStalledEffects: (limit, runId, offset) => runs.listStalledEffects(limit, runId, offset),
          resolveStalled: (runId, input, audit) => runs.resolveStalled(runId, input, audit),
          escalateStalledClaim: (key, input, audit) =>
            runs.escalateStalledClaim(key, input, audit),
          // The one recovery write that touches `stage_effect` belongs to the ledger that owns that
          // table — including the epoch attestation `0021_stage_effect_epoch_guard` requires — not to
          // the run store.
          resolveStalledClaim: (key, input, actor, audit) =>
            effects.resolveClaim(key, input.outcome, input.evidence, actor, audit),
        },
        // A cancellation is the run record's own intent, written with its audit event in one
        // transaction. Nothing here touches a claim or a stage that is already running.
        cancel: {
          requestCancel: (runId, input, audit, projectIds) => runs.requestCancel(runId, input, audit, projectIds),
        },
        // The durable reservation holds the worker's gateways write before a provider attempt: an
        // operator lists them and closes one with their own evidence (readiness gap 7 residual,
        // FA-024). The store is the same table the worker recovers its headroom from, so a hold an
        // operator settles here stops being re-applied at the next boot.
        reservations: new PostgresReservationStore(pool),
        ready: async () => {
          await pool.query('SELECT 1');
          return true;
        },
      },
      config,
    );

    const server = await new Promise<ServerType>((resolveServer, reject) => {
      const listening = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () =>
        resolveServer(listening),
      );
      listening.once('error', reject);
    });

    let closed = false;
    return {
      server,
      port: config.port,
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        // `close()` waits for every open connection, and a live /api/stream response never ends on its
        // own — so the open connections are closed too, or shutdown hangs while the console is open.
        const stopped = new Promise<void>((done) => server.close(() => done()));
        if ('closeAllConnections' in server) {
          server.closeAllConnections();
        }
        await stopped;
        await queue.close();
        await pool.end();
      },
    };
  } catch (error) {
    await engine?.close().catch(() => {});
    await pool.end().catch(() => {});
    throw error;
  }
}

function isInvokedDirectly(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);
}

if (isInvokedDirectly()) {
  bootstrapApi()
    .then((runtime) => {
      console.log(`api listening on port ${runtime.port}`);
      process.send?.({ type: 'buildasaas.ready', service: 'api' });
      let stopping = false;
      const shutdown = (): void => {
        // A second signal during a slow shutdown forces the exit, as an operator expects.
        if (stopping) {
          process.exit(1);
        }
        stopping = true;
        runtime.close().then(
          () => process.exit(0),
          (error: unknown) => {
            console.error(`api: shutdown: ${describeError(error)}`);
            process.exit(1);
          },
        );
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((error: unknown) => {
      console.error(`api: ${describeError(error)}`);
      process.exit(1);
    });
}
