import type { DeploymentProvider } from './provider.js';
import { SimulatedDeploymentProvider } from './simulated-provider.js';

/**
 * The providers this repository can actually construct.
 *
 * One entry, and it changes nothing outside its own memory. That is the honest state of the
 * repository: it contains no Dockerfile, no IaC, no CI deploy job and no cloud SDK, so there is no
 * deployment mechanism to bind to. The loader therefore refuses an unknown name rather than silently
 * falling back, and the deployment refuses to wire itself unless a provider is named explicitly — the
 * same fail-closed shape as `WORKER_HANDLERS` refusing an empty registry.
 */
export const DEPLOYMENT_PROVIDERS = ['simulated'] as const;
export type DeploymentProviderName = (typeof DEPLOYMENT_PROVIDERS)[number];

export interface DeploymentConfig {
  provider: DeploymentProviderName;
  /** The principal deployments act as. Required, so a deployment cannot act anonymously. */
  actor: string;
  /** The provenance that substantiates that principal's trust. Absent, no deploy can be authorised. */
  provenanceId?: string;
}

/** `undefined` when deployment is not configured at all, so a worker can leave it unwired. */
export function loadDeploymentConfigIfConfigured(
  env: NodeJS.ProcessEnv = process.env,
): DeploymentConfig | undefined {
  return (env.DEPLOYMENT_PROVIDER ?? '').trim().length === 0 ? undefined : loadDeploymentConfig(env);
}

export function loadDeploymentConfig(env: NodeJS.ProcessEnv = process.env): DeploymentConfig {
  const name = (env.DEPLOYMENT_PROVIDER ?? '').trim();
  if (name.length === 0) {
    throw new Error(
      'DEPLOYMENT_PROVIDER is required to run deployment stages; there is no default, because a default would decide where releases go',
    );
  }
  if (!(DEPLOYMENT_PROVIDERS as readonly string[]).includes(name)) {
    throw new Error(
      `unknown DEPLOYMENT_PROVIDER '${name}'; implemented: ${DEPLOYMENT_PROVIDERS.join(', ')}. A real provider must be implemented before this subsystem can put a release anywhere (docs/DEPLOYMENT.md)`,
    );
  }
  const actor = (env.DEPLOYMENT_ACTOR ?? '').trim();
  if (actor.length === 0) {
    throw new Error(
      'DEPLOYMENT_ACTOR is required when deployment is configured: a deployment must act as a named principal, not anonymously',
    );
  }
  const provenanceId = (env.DEPLOYMENT_PROVENANCE_ID ?? '').trim();
  return {
    provider: name as DeploymentProviderName,
    actor,
    ...(provenanceId.length === 0 ? {} : { provenanceId }),
  };
}

export function createDeploymentProvider(config: DeploymentConfig): DeploymentProvider {
  switch (config.provider) {
    case 'simulated':
      return new SimulatedDeploymentProvider();
  }
}
