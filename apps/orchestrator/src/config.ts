import type { ProviderId } from '@buildasaas/model-gateway';
import { DEFAULT_BACKOFF_MS, DEFAULT_JOB_ATTEMPTS } from '@buildasaas/workflow';

/** The providers the adapters implement. A name outside this set is refused, never guessed at. */
export const SUPPORTED_PROVIDERS: readonly ProviderId[] = ['openai', 'anthropic'];

/** Model access configuration, read from the environment (never logged, never committed). */
export interface ModelConfig {
  provider: ProviderId;
  apiKey: string;
  /** Host + prefix of the gateway; the adapter appends `/v1/...`. */
  baseUrl: string;
  model: string;
}

/**
 * Reads the model configuration. Fails fast with an actionable message rather than starting a run
 * that cannot call a provider. The key itself is never included in an error.
 */
export function loadModelConfig(env: NodeJS.ProcessEnv = process.env): ModelConfig {
  const apiKey = (env.MODEL_API_KEY ?? '').trim();
  if (apiKey === '') {
    throw new Error('MODEL_API_KEY is required (put it in the gitignored .env)');
  }
  const baseUrl = (env.MODEL_BASE_URL ?? '').trim();
  if (baseUrl === '') {
    throw new Error('MODEL_BASE_URL is required (host + prefix, e.g. https://api.groq.com/openai)');
  }
  const model = (env.MODEL_NAME ?? '').trim();
  if (model === '') {
    throw new Error('MODEL_NAME is required (the provider model id)');
  }
  const provider = (env.MODEL_PROVIDER ?? 'openai').trim();
  if (!SUPPORTED_PROVIDERS.includes(provider as ProviderId)) {
    throw new Error(
      `unsupported MODEL_PROVIDER '${provider}': supported providers are ${SUPPORTED_PROVIDERS.join(', ')}`,
    );
  }
  return { provider: provider as ProviderId, apiKey, baseUrl, model };
}

/** Queue retry policy, read from the environment (R1, R36). */
export interface QueueConfig {
  /** Attempts per job, including the first. Below 1 BullMQ would not run the job at all. */
  attempts: number;
  /** Exponential backoff base, in milliseconds. Zero retries immediately. */
  backoffMs: number;
}

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min} (got '${raw}')`);
  }
  return value;
}

/**
 * Reads the queue retry policy. Fails fast on a value that would silently disable retries, because a
 * job with one attempt is lost on failure rather than retried.
 */
export function loadQueueConfig(env: NodeJS.ProcessEnv = process.env): QueueConfig {
  return {
    attempts: readInt(env, 'QUEUE_JOB_ATTEMPTS', DEFAULT_JOB_ATTEMPTS, 1),
    backoffMs: readInt(env, 'QUEUE_BACKOFF_MS', DEFAULT_BACKOFF_MS, 0),
  };
}

/** The agent path's boot configuration (Phase 3). */
export interface AgentPathBootConfig {
  /** The bounded revision loop's limit. Below 1 no revision can happen. */
  maxRevisions: number;
}

export const DEFAULT_AGENT_PATH_MAX_REVISIONS = 3;

/**
 * Reads the agent path's configuration. The revision bound is validated **here**, at boot, rather
 * than in the loop: a stage that discovers its own bound is invalid mid-run has already spent the
 * revision it was told it had.
 */
export function loadAgentPathConfig(env: NodeJS.ProcessEnv = process.env): AgentPathBootConfig {
  return {
    maxRevisions: readInt(env, 'AGENT_PATH_MAX_REVISIONS', DEFAULT_AGENT_PATH_MAX_REVISIONS, 1),
  };
}
