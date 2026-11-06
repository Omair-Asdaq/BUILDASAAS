import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresRunStore,
  PostgresUnknownUsageStore,
  createPool,
  loadDatabaseUrl,
  runMigrations,
} from '@buildasaas/memory';
import type { ModelGateway } from '@buildasaas/model-gateway';
import { describeError } from '@buildasaas/observability';
import { loadPolicyEngine } from '@buildasaas/policy';
import type { PolicyEngine } from '@buildasaas/policy';
import type { RunRequest } from '@buildasaas/runtime';
import { BullMqEngine, WORKFLOW_QUEUE, loadRedisUrl } from '@buildasaas/workflow';

import { loadModelConfig, loadQueueConfig } from './config.js';
import { buildGateway } from './gateway.js';
import { startRun } from './index.js';

/**
 * The assembler for the producer side. Until this existed, `apps/orchestrator` was a library of
 * builders that nothing ran: `node dist/index.js` loaded the exports and exited, so the run path was
 * implemented but never started (audit finding C4).
 *
 * Configuration is validated **before** any connection is opened, so a misconfigured process refuses
 * to start instead of coming up and silently doing nothing.
 */
export interface OrchestratorRuntime {
  readonly queueName: string;
  readonly pool: ReturnType<typeof createPool>;
  readonly eventLog: PostgresEventLog;
  readonly effects: PostgresEffectLedger;
  readonly runs: PostgresRunStore;
  readonly killSwitch: PostgresKillSwitchStore;
  readonly policy: PolicyEngine;
  /**
   * The producer's model access. Built (and `MODEL_*` therefore required) even though the producer
   * does not call it: this is the same configuration the run path uses, so validating it here fails
   * the boot on a missing/malformed model rather than the first run.
   */
  readonly gateway: ModelGateway;
  readonly engine: BullMqEngine<RunRequest>;
  /** Enqueue a run; the request travels in the payload (ADR 0010). */
  startRun(request: RunRequest): Promise<void>;
  close(): Promise<void>;
}

export interface OrchestratorBootstrapOptions {
  /** Tests use a unique queue so a stale job cannot make an assertion ambiguous. */
  queueName?: string;
}

export async function bootstrapOrchestrator(
  env: NodeJS.ProcessEnv = process.env,
  options: OrchestratorBootstrapOptions = {},
): Promise<OrchestratorRuntime> {
  const databaseUrl = loadDatabaseUrl(env);
  const redisUrl = loadRedisUrl(env);
  const queueConfig = loadQueueConfig(env);
  const modelConfig = loadModelConfig(env);

  const pool = createPool(databaseUrl);
  try {
    await runMigrations(pool, { effectEpochDrainAcknowledged: env.MIGRATION_EFFECT_EPOCH_DRAINED === '1' });
  } catch (error) {
    await pool.end();
    throw error;
  }

  const queueName = options.queueName ?? WORKFLOW_QUEUE;
  const eventLog = new PostgresEventLog(pool);
  const effects = new PostgresEffectLedger(pool);
  const runs = new PostgresRunStore(pool);
  const killSwitch = new PostgresKillSwitchStore(pool);
  const policy = loadPolicyEngine(env);
  // The producer never calls the model itself — the worker's stages do — but the gateway is built
  // here deliberately: a missing or malformed MODEL_* then fails the boot rather than the first run,
  // and the same configuration is what the run path will use. (Requiring MODEL_* from the producer is
  // therefore intentional; a producer-only deployment still supplies it.)
  // The unknown-usage sink is attached because this process owns a pool: an attempt whose usage was
  // never reported is recorded durably rather than only warned about (FA-024).
  // No durable reservation hold and no boot recovery here, deliberately: this gateway configures no
  // per-route cost cap, so a hold would carry no USD reservation and there would be no ceiling to
  // re-apply one to. The worker's gateways, which do carry `MODEL_COST_CAP_USD`, hold and recover.
  const gateway = buildGateway(modelConfig, {
    unknownUsageSink: new PostgresUnknownUsageStore(pool),
  });
  const engine = new BullMqEngine<RunRequest>(redisUrl, queueName, queueConfig, {
    // Report what happened to the *run*, not to the job. A job marked 'completed' says nothing about
    // whether the run succeeded, which made every failed run read as succeeded (R60).
    resolveRunStatus: (runId) => runs.statusOf(runId),
  });

  return {
    queueName,
    pool,
    eventLog,
    effects,
    runs,
    killSwitch,
    policy,
    engine,
    gateway,
    startRun: (request) => startRun(engine, runs, request),
    close: async () => {
      await engine.close();
      await pool.end();
    },
  };
}

function isInvokedDirectly(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);
}

async function main(): Promise<void> {
  const runtime = await bootstrapOrchestrator();
  try {
    console.log(`orchestrator ready — queue '${runtime.queueName}'`);

    const flag = process.argv.indexOf('--request');
    if (flag !== -1) {
      const path = process.argv[flag + 1];
      if (path === undefined) {
        throw new Error('--request needs a path to a JSON run request');
      }
      const request = JSON.parse(readFileSync(path, 'utf8')) as RunRequest;
      await runtime.startRun(request);
      console.log(`recorded run '${request.runId}' for dispatch`);
    }
  } finally {
    // Closed on every path: an error after bootstrap must not leave the ioredis/pool connection open,
    // which would keep the process alive instead of exiting.
    await runtime.close();
  }
}

if (isInvokedDirectly()) {
  main().catch((error: unknown) => {
    console.error(`orchestrator: ${describeError(error)}`);
    // Explicit exit: with a live connection, `process.exitCode = 1` alone does not terminate.
    process.exit(1);
  });
}
