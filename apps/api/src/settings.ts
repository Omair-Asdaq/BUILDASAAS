import type { Settings } from '@buildasaas/contracts';

/**
 * The effective configuration, as the Settings screen shows it, assembled in the API from the
 * environment it shares with the worker (both read the same `.env`).
 *
 * **Nothing secret leaves here.** Only an explicit allowlist of variables is read, each for a value
 * that is safe to display: a provider name is not a credential, and a base URL is reduced to its host
 * so a URL that embeds `user:pass@` cannot smuggle one out. There is deliberately no branch that reads
 * `*_API_KEY`, `API_TOKEN` or any other secret: a key cannot leak from a field that is never read.
 */

function text(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = (env[name] ?? '').trim();
  return value === '' ? null : value;
}

function positiveNumber(env: NodeJS.ProcessEnv, name: string): number | null {
  const raw = text(env, name);
  if (raw === null) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function list(env: NodeJS.ProcessEnv, name: string): string[] {
  return (env[name] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/**
 * A base URL reduced to its host. Anything else about it — path, query, userinfo — is dropped rather
 * than shown, so a credential embedded in a URL (or a proxy secret in a path) cannot ride along.
 */
export function baseUrlHost(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  try {
    const host = new URL(raw).host;
    return host === '' ? null : host;
  } catch {
    // A value that is not a URL is not displayed at all: echoing it would show whatever it holds.
    return null;
  }
}

/** The subsystem names the worker registers, as the operator stated them. */
export function configuredSubsystems(env: NodeJS.ProcessEnv): string[] {
  const subsystems: string[] = [];
  if (text(env, 'AGENT_PATH_ROOT') !== null) {
    subsystems.push('agent path');
  }
  if (text(env, 'AGENT_MESH') === '1') {
    subsystems.push('agentic mesh');
  }
  if (text(env, 'RESEARCH_PATH') === '1') {
    subsystems.push('research path');
  }
  if (text(env, 'PHASE_PATH') === '1') {
    subsystems.push('phase pipeline');
  }
  if (text(env, 'IMAGE_BUILD_ROOT') !== null) {
    subsystems.push('image build');
  }
  if (text(env, 'DEPLOYMENT_PROVIDER') !== null) {
    subsystems.push('deployment');
  }
  if (text(env, 'WORKER_HANDLERS') !== null) {
    subsystems.push('handler module');
  }
  return subsystems;
}

/**
 * Builds the settings view. `operator` and `roles` come from the validated API config, not from the
 * environment directly, so the screen shows the principal that is actually acting.
 */
export function describeSettings(
  operator: { name: string; roles: readonly string[] },
  env: NodeJS.ProcessEnv = process.env,
): Settings {
  const reviewName = text(env, 'REVIEW_MODEL_NAME');
  return {
    operator: { name: operator.name, roles: [...operator.roles] },
    models: {
      provider: text(env, 'MODEL_PROVIDER') ?? 'openai',
      name: text(env, 'MODEL_NAME') ?? 'unset',
      baseUrlHost: baseUrlHost(text(env, 'MODEL_BASE_URL')),
      priceInPerMillion: positiveNumber(env, 'MODEL_PRICE_IN'),
      priceOutPerMillion: positiveNumber(env, 'MODEL_PRICE_OUT'),
      priceCachedInPerMillion: positiveNumber(env, 'MODEL_PRICE_CACHED_IN'),
      costCapUsd: positiveNumber(env, 'MODEL_COST_CAP_USD'),
    },
    review:
      reviewName === null
        ? null
        : {
            provider: text(env, 'REVIEW_MODEL_PROVIDER') ?? 'openai',
            name: reviewName,
            baseUrlHost: baseUrlHost(text(env, 'REVIEW_MODEL_BASE_URL')),
            family: text(env, 'AGENT_PATH_REVIEWER_FAMILY'),
          },
    families: {
      coder: text(env, 'AGENT_PATH_CODER_FAMILY'),
      reviewer: text(env, 'AGENT_PATH_REVIEWER_FAMILY'),
    },
    policy: { allowedActions: list(env, 'POLICY_ALLOWED_ACTIONS') },
    sandbox: {
      docker: text(env, 'SANDBOX_DOCKER') === '1',
      image: text(env, 'AGENT_PATH_IMAGE'),
      egressHosts: list(env, 'SANDBOX_EGRESS_HOSTS'),
    },
    paths: {
      agentWorkspaceRoot: text(env, 'AGENT_PATH_ROOT'),
      phaseArtifactRoot: text(env, 'PHASE_ARTIFACT_ROOT'),
    },
  };
}
