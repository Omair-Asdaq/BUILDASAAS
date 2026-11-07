import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { WebFetcher } from '@buildasaas/research';
import type { RunRequest } from '@buildasaas/runtime';
import { BullMqEngine } from '@buildasaas/workflow';
import { afterAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';
import type { WorkerRuntime } from './main.js';

const redisUrl = process.env.REDIS_URL ?? '';
const QUEUE = `buildasaas-phases-${Date.now()}`;
const CATEGORIES = [
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
] as const;

const fetcher: WebFetcher = {
  fetch: () =>
    Promise.resolve({
      ok: true,
      status: 200,
      contentType: 'text/plain',
      body: [
        'reporting dashboard is slow and confusing',
        'reporting dashboard is slow for the finance team',
        'invoice export is missing',
        'onboarding requires manual setup',
      ].join('\n'),
    }),
};

function env(artifactRoot: string): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(base)) {
    if (
      key.startsWith('AGENT_PATH_') ||
      key === 'RESEARCH_PATH' ||
      key === 'AGENT_MESH' ||
      key === 'DEPLOYMENT_PROVIDER'
    ) {
      delete base[key];
    }
  }
  return {
    ...base,
    PHASE_PATH: '1',
    PHASE_ARTIFACT_ROOT: artifactRoot,
    PHASE_ACTOR: 'system:pipeline',
    POLICY_ALLOWED_ACTIONS: 'read,web_fetch,generate,persist',
  };
}

const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('phase pipeline <-> postgres + redis', () => {
  let runtime: WorkerRuntime | undefined;
  let engine: BullMqEngine<RunRequest> | undefined;
  const roots: string[] = [];

  afterAll(async () => {
    await engine?.close();
    await runtime?.close();
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  });

  it('generates and persists phases 1-8 through the running worker', async () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-phases-it-'));
    roots.push(root);
    runtime = await bootstrapWorker(env(root), {
      queueName: `${QUEUE}-run`,
      phase: { fetcher },
    });
    expect(Object.keys(runtime.handlers).sort()).toEqual(['phases', 'phases-persist']);

    engine = new BullMqEngine<RunRequest>(redisUrl, `${QUEUE}-run`);
    const runId = `phases-run-${Date.now()}`;
    const request: RunRequest = {
      runId,
      actor: 'phase-test',
      kind: 'product',
      stages: [
        {
          key: 'phases',
          action: 'generate',
          resource: 'pipeline:phases',
          retrySafe: true,
          params: {
            goal: 'Find underserved B2B finance pain',
            market: 'b2b-finance',
            sources: CATEGORIES.map((category) => ({
              url: `https://example.com/${category}`,
              category,
            })),
          },
        },
        {
          key: 'phases-persist',
          action: 'persist',
          resource: 'postgres:phases',
          retrySafe: true,
          params: {},
        },
      ],
    };

    const completed = new Promise<void>((resolve, reject) => {
      runtime!.worker.once('completed', () => resolve());
      runtime!.worker.once('failed', (_job, error) => reject(error));
    });
    await runtime.runs.request({ runId, kind: 'product', actor: 'phase-test' });
    await engine.start({ runId, request });
    await completed;

    expect(await runtime.runs.statusOf(runId)).toBe('succeeded');

    const phases = await runtime.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM phase_run WHERE run_id = $1`,
      [runId],
    );
    expect(Number(phases.rows[0]?.count)).toBe(8);

    const concepts = await runtime.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM concept WHERE id LIKE $1`,
      [`${runId}:%`],
    );
    expect(Number(concepts.rows[0]?.count)).toBeGreaterThan(0);

    const events = (await runtime.eventLog.read()).filter((event) =>
      JSON.stringify(event.payload).includes(runId),
    );
    const persist = events.find(
      (event) =>
        event.type === 'stage.succeeded' &&
        JSON.stringify(event.payload).includes('phases-persist'),
    );
    expect((persist?.payload as { detail?: string }).detail).toMatch(/phase_run=8/);
  }, 60_000);
});
