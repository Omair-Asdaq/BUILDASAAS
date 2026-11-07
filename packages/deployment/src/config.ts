import { resolve } from 'node:path';

import { DockerComposeProvider } from './docker-compose-provider.js';
import type { DeploymentProvider } from './provider.js';
import { SimulatedDeploymentProvider } from './simulated-provider.js';

/**
 * The providers this repository can actually construct.
 *
 * `simulated` changes nothing outside its own memory. `docker-compose` is a **real** mechanism: it
 * brings a Compose service up on the release's image and reports what is running. A name outside this
 * list is refused rather than silently falling back, and the deployment refuses to wire itself unless a
 * provider is named explicitly — the same fail-closed shape as `WORKER_HANDLERS` refusing an empty
 * registry.
 */
export const DEPLOYMENT_PROVIDERS = ['simulated', 'docker-compose'] as const;
export type DeploymentProviderName = (typeof DEPLOYMENT_PROVIDERS)[number];

/** Where the compose provider finds its stack. Required for — and only read by — that provider. */
export interface ComposeConfig {
  file: string;
  service: string;
  project?: string;
  behaviouralCheck?: string[];
}

export interface DeploymentConfig {
  provider: DeploymentProviderName;
  /** The principal deployments act as. Required, so a deployment cannot act anonymously. */
  actor: string;
  /** The provenance that substantiates that principal's trust. Absent, no deploy can be authorised. */
  provenanceId?: string;
  compose?: ComposeConfig;
}

/**
 * Splits a comma-separated environment value into entries.
 *
 * Deliberately naive: the only caller is `DEPLOYMENT_COMPOSE_BEHAVIOURAL_CHECK`, an argv, and no argv
 * element may itself contain a comma — so there is no need for (and no support for) quoting or
 * escaping. A value that needs a literal comma would have to be supplied some other way; that
 * limitation is stated here rather than discovered.
 */
function readList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** The builder's inputs, when packaging a run's workspace into an image is configured. */
export interface ImageBuildConfig {
  guardRoot: string;
  dockerfile: string;
  contextRoot?: string;
  imageRepo: string;
  buildNetwork: 'none' | 'default';
  stages: string[];
}

/**
 * `IMAGE_BUILD_ROOT` + `IMAGE_BUILD_DOCKERFILE` + `IMAGE_BUILD_REPO` configure the build stage.
 * The Dockerfile is operator-owned and must be outside every run workspace; the builder enforces
 * that, but the loader also refuses a relative path or a missing value at boot.
 */
export function loadImageBuildConfigIfConfigured(
  env: NodeJS.ProcessEnv = process.env,
): ImageBuildConfig | undefined {
  const root = (env.IMAGE_BUILD_ROOT ?? '').trim();
  const dockerfile = (env.IMAGE_BUILD_DOCKERFILE ?? '').trim();
  const repo = (env.IMAGE_BUILD_REPO ?? '').trim();
  if (root === '' && dockerfile === '' && repo === '') {
    return undefined;
  }
  if (root === '' || dockerfile === '' || repo === '') {
    throw new Error(
      'IMAGE_BUILD_ROOT, IMAGE_BUILD_DOCKERFILE and IMAGE_BUILD_REPO must be set together',
    );
  }
  const network = (env.IMAGE_BUILD_NETWORK ?? 'none').trim();
  if (network !== 'none' && network !== 'default') {
    throw new Error(`IMAGE_BUILD_NETWORK must be 'none' or 'default' (got '${network}')`);
  }
  const contextRoot = (env.IMAGE_BUILD_CONTEXT_ROOT ?? '').trim();
  const stages = readList(env.IMAGE_BUILD_STAGES);
  return {
    guardRoot: resolve(root),
    dockerfile: resolve(dockerfile),
    ...(contextRoot === '' ? {} : { contextRoot: resolve(contextRoot) }),
    imageRepo: repo,
    buildNetwork: network,
    stages: stages.length === 0 ? ['build-image'] : stages,
  };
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
      `unknown DEPLOYMENT_PROVIDER '${name}'; implemented: ${DEPLOYMENT_PROVIDERS.join(', ')}. An unknown name is refused, never fallen back on (docs/DEPLOYMENT.md)`,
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
    ...(name === 'docker-compose' ? { compose: loadComposeConfig(env) } : {}),
  };
}

/** The Compose stack the `docker-compose` provider drives. Required for that provider only. */
function loadComposeConfig(env: NodeJS.ProcessEnv): ComposeConfig {
  const file = (env.DEPLOYMENT_COMPOSE_FILE ?? '').trim();
  if (file === '') {
    throw new Error('DEPLOYMENT_COMPOSE_FILE is required when DEPLOYMENT_PROVIDER=docker-compose');
  }
  const service = (env.DEPLOYMENT_COMPOSE_SERVICE ?? '').trim();
  if (service === '') {
    throw new Error('DEPLOYMENT_COMPOSE_SERVICE is required when DEPLOYMENT_PROVIDER=docker-compose');
  }
  const project = (env.DEPLOYMENT_COMPOSE_PROJECT ?? '').trim();
  const behaviouralCheck = readList(env.DEPLOYMENT_COMPOSE_BEHAVIOURAL_CHECK);
  return {
    file,
    service,
    ...(project === '' ? {} : { project }),
    ...(behaviouralCheck.length === 0 ? {} : { behaviouralCheck }),
  };
}

export function createDeploymentProvider(config: DeploymentConfig): DeploymentProvider {
  switch (config.provider) {
    case 'simulated':
      return new SimulatedDeploymentProvider();
    case 'docker-compose': {
      const compose = config.compose;
      if (compose === undefined) {
        throw new Error('docker-compose provider: compose configuration is missing');
      }
      return new DockerComposeProvider({
        composeFile: compose.file,
        service: compose.service,
        ...(compose.project === undefined ? {} : { project: compose.project }),
        ...(compose.behaviouralCheck === undefined ? {} : { behaviouralCheck: compose.behaviouralCheck }),
      });
    }
  }
}
