import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { serve } from '@hono/node-server';
import type { ServerType } from '@hono/node-server';

import {
  PostgresAlertStore,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresKnowledgeStore,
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
import { locateProducts, readDeployments } from './products.js';
import { PostgresRunUsage } from './run-usage.js';
import { configuredSubsystems, describeSettings } from './settings.js';

export interface ApiRuntime {
  readonly server: ServerType;
  readonly port: number;
  /** The directory the console is served from, or null when no build was found. */
  readonly uiDist: string | null;
  close(): Promise<void>;
}

/** The repo root, found by walking up to the workspace file, so `dist` depth changes nothing. */
function repoRoot(from: string): string {
  let current = resolve(from);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return resolve(from);
    }
    current = parent;
  }
}

/**
 * Where the built console lives. `CONTROL_UI=0` serves no console at all; `CONTROL_UI_DIST`
 * overrides the directory; the default is the sibling app's dist, resolved from the repo root rather
 * than the process cwd, so the API finds it wherever it is started from. Null — and the API serves no
 * UI — when there is no build: a source checkout must still boot.
 */
export function resolveUiDist(env: NodeJS.ProcessEnv = process.env): string | null {
  if ((env.CONTROL_UI ?? '').trim() === '0') {
    return null;
  }
  const configured = (env.CONTROL_UI_DIST ?? '').trim();
  const directory =
    configured !== ''
      ? resolve(configured)
      : join(repoRoot(dirname(fileURLToPath(import.meta.url))), 'apps', 'control-ui', 'dist');
  return existsSync(join(directory, 'index.html')) ? directory : null;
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
  // Resolved before the pool opens: a missing build is not a boot failure, only a missing console.
  const uiDist = resolveUiDist(env);

  const pool = createPool(databaseUrl);
  let engine: BullMqEngine<RunRequest> | undefined;
  try {
    await runMigrations(pool);
    const runs = new PostgresRunStore(pool);
    const events = new PostgresEventLog(pool);
    engine = new BullMqEngine<RunRequest>(redisUrl, WORKFLOW_QUEUE, queueConfig, {
      resolveRunStatus: (runId) => runs.statusOf(runId),
    });
    const queue = engine;
    // The same `model.usage` events the runs page sums, asked for in one statement per project list.
    const runUsage = new PostgresRunUsage(pool);
    // The deployment records the console reads, and the lookup its `/apps/<id>/` proxy resolves through.
    // One store for both, so a card and a proxy cannot disagree about which deployment is serving.
    const deployments = new PostgresDeploymentStore(pool);
    const subsystems = configuredSubsystems(env);
    const app = createApp(
      {
        runs,
        startRun: (request) => startRun(queue, runs, request),
        events,
        audit: events,
        approvals: new PostgresApprovalStore(pool),
        killSwitch: new PostgresKillSwitchStore(pool),
        alerts: new PostgresAlertStore(pool),
        knowledge: new PostgresKnowledgeStore(pool),
        queue: { counts: () => queue.counts() },
        runUsage,
        deployments: readDeployments(deployments),
        products: locateProducts(deployments),
        settings: () =>
          Promise.resolve(
            describeSettings(
              { name: config.operator, roles: config.operatorRoles },
              env,
            ),
          ),
        consoleBuilt: () => uiDist !== null,
        subsystems: () => subsystems,
        ready: async () => {
          await pool.query('SELECT 1');
          return true;
        },
      },
      config,
      uiDist === null ? {} : { uiDist },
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
      uiDist,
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
      console.log(
        runtime.uiDist === null
          ? 'console not built (pnpm --filter @buildasaas/control-ui build); serving the API only'
          : `console served from ${runtime.uiDist}`,
      );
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
