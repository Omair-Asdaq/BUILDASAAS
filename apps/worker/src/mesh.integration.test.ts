import type { ModelGateway } from '@buildasaas/model-gateway';
import type { RunRequest } from '@buildasaas/runtime';
import { BullMqEngine } from '@buildasaas/workflow';
import { afterAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';
import type { WorkerRuntime } from './main.js';
import type { WorkerModelGateways } from './agent-path.js';

const redisUrl = process.env.REDIS_URL ?? '';
const QUEUE = `buildasaas-mesh-${Date.now()}`;

function gateway(text: string): ModelGateway {
  return {
    complete: () =>
      Promise.resolve({
        text,
        provider: 'openai',
        model: 'fake',
        tokensIn: 1,
        tokensOut: 1,
        reasoningTokens: null,
        cached: false,
        cacheKind: 'none',
        similarity: null,
        costUsd: 0,
        latencyMs: 1,
      }),
    embed: () => Promise.resolve(new Array<number>(1536).fill(0)),
    stream: async function* () {
      await Promise.resolve();
      yield text;
    },
    cacheStats: () => ({ hits: 0, misses: 0, rate: 0, savedTokens: 0 }),
    embeddingCacheStats: () => ({ hits: 0, misses: 0, rate: 0, savedTokens: 0 }),
  } as unknown as ModelGateway;
}

function models(reviewerText: string): WorkerModelGateways {
  return {
    coder: gateway('export function health() { return { ok: true }; }'),
    reviewer: gateway(reviewerText),
    reviewerConfigured: true,
    tier: 'L',
  };
}

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = { ...process.env, ...overrides };
  // A developer shell may carry AGENT_PATH_*/RESEARCH_PATH; keep this suite about the mesh.
  for (const key of Object.keys(base)) {
    if (
      key.startsWith('AGENT_PATH_') ||
      key === 'RESEARCH_PATH' ||
      key === 'DEPLOYMENT_PROVIDER'
    ) {
      delete base[key];
    }
  }
  return {
    ...base,
    MODEL_API_KEY: 'not-a-real-key',
    MODEL_BASE_URL: 'https://example.invalid',
    MODEL_NAME: 'test-model',
    MODEL_PROVIDER: 'openai',
    REVIEW_MODEL_API_KEY: 'not-a-real-key',
    REVIEW_MODEL_BASE_URL: 'https://example.invalid',
    REVIEW_MODEL_NAME: 'review-model',
    REVIEW_MODEL_PROVIDER: 'openai',
    AGENT_MESH: '1',
    AGENT_MESH_CODER_FAMILY: 'family-a',
    AGENT_MESH_REVIEWER_FAMILY: 'family-b',
    POLICY_ALLOWED_ACTIONS: 'read,write',
    ...overrides,
  };
}

const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('agentic mesh <-> postgres + redis', () => {
  let runtime: WorkerRuntime | undefined;
  let engine: BullMqEngine<RunRequest> | undefined;

  afterAll(async () => {
    await engine?.close();
    await runtime?.close();
  });

  it('runs a capability stage through a specialist and an independent critic', async () => {
    runtime = await bootstrapWorker(env(), {
      queueName: `${QUEUE}-ok`,
      models: models('{"score":0.9,"accepted":true,"findings":[]}'),
    });
    engine = new BullMqEngine<RunRequest>(redisUrl, `${QUEUE}-ok`);
    const runId = `mesh-ok-${Date.now()}`;
    const request: RunRequest = {
      runId,
      actor: 'mesh-test',
      kind: 'build',
      stages: [
        {
          key: 'build-api',
          action: 'write',
          resource: 'mesh:backend',
          capability: 'implement-api',
          skillId: 'build-api',
          params: { contract: 'GET /health' },
        },
      ],
    };

    const completed = new Promise<void>((resolve, reject) => {
      runtime!.worker.once('completed', () => resolve());
      runtime!.worker.once('failed', (_job, error) => reject(error));
    });
    await runtime.runs.request({ runId, kind: 'build', actor: 'mesh-test' });
    await engine.start({ runId, request });
    await completed;

    expect(await runtime.runs.statusOf(runId)).toBe('succeeded');
    const events = (await runtime.eventLog.read()).filter((event) =>
      JSON.stringify(event.payload).includes(runId),
    );
    const succeeded = events.find(
      (event) => event.type === 'stage.succeeded' && JSON.stringify(event.payload).includes('build-api'),
    );
    const detail = (succeeded?.payload as { detail?: string }).detail ?? '';
    expect(detail).toContain('agent:backend -> agent:critic');
    expect(detail).toContain('score 0.900');
  }, 60_000);

  it('refuses a mesh stage whose critic returns no score, instead of accepting it', async () => {
    const runtime2 = await bootstrapWorker(env(), {
      queueName: `${QUEUE}-reject`,
      // A prose-only review cannot be accepted: the orchestrator falls back to its verifier and
      // reports the review as non-independent.
      models: models('It looks fine to me.'),
    });
    const engine2 = new BullMqEngine<RunRequest>(redisUrl, `${QUEUE}-reject`);
    try {
      const runId = `mesh-reject-${Date.now()}`;
      const request: RunRequest = {
        runId,
        actor: 'mesh-test',
        kind: 'build',
        stages: [
          {
            key: 'build-api',
            action: 'write',
            resource: 'mesh:backend',
            capability: 'implement-api',
            skillId: 'build-api',
            params: { contract: 'GET /health' },
          },
        ],
      };
      const completed = new Promise<void>((resolve, reject) => {
        runtime2.worker.once('completed', () => resolve());
        runtime2.worker.once('failed', (_job, error) => reject(error));
      });
      await runtime2.runs.request({ runId, kind: 'build', actor: 'mesh-test' });
      await engine2.start({ runId, request });
      await completed;

      expect(await runtime2.runs.statusOf(runId)).toBe('unresolved');
      const events = (await runtime2.eventLog.read()).filter((event) =>
        JSON.stringify(event.payload).includes(runId),
      );
      expect(events.some((event) => event.type === 'stage.unresolved')).toBe(true);
    } finally {
      await engine2.close();
      await runtime2.close();
    }
  }, 60_000);
});
