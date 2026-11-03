import { existsSync, readFileSync } from 'node:fs';

import { ENVIRONMENTS, REQUEST_DEPLOY_ACTION, imageTag, releaseRequestResource } from '@buildasaas/deployment';
import type { Environment, ImageBuilder, ReleaseIdentity } from '@buildasaas/deployment';
import { StageOutcome } from '@buildasaas/runtime';
import type { Authorizer, RunRequest, StageHandler, StageSpec } from '@buildasaas/runtime';

import type { PendingRunSubmitter } from './pending-dispatch.js';

/**
 * From a reviewed build to a running release (Phase 5 after Phase 3): the `package` stage builds an image
 * from the run's workspace and queues a release run whose one stage asks the deployment subsystem to deploy
 * it. Without this, a build ended as a reviewed tree on disk and nothing ever ran it.
 *
 * - **Only a reviewed build is released.** The stage reads the run's own event log for a succeeded
 *   `review` stage; a `package` stage submitted on its own has no build behind it and is refused. The
 *   release's `verification` is that record, consumed rather than re-run (`ReleaseIdentity`).
 * - **Packaging is not deploying.** The image is built offline (`DockerImageBuilder`); the release run's
 *   stage is a *request* (`request_deploy`), and `DeploymentService` decides whether it may happen — policy
 *   on `deploy`, the environment authority, a recorded approval, substantiated trust — then verifies the
 *   running release and keeps the record a rollback returns to.
 * - **One release per build.** The release run's id is fixed per build run, so a redelivered stage queues
 *   the same run again (the queue keys a job by its run id) rather than a second deployment.
 */
export const PACKAGE_STAGE = 'package';

/** The stage a build run carries to be released; appended after the agent path's four. */
export const PACKAGE_STAGE_SPEC: StageSpec = {
  key: PACKAGE_STAGE,
  action: 'package',
  resource: 'image:workspace',
  // Rebuilding the same tree under the same tag, and queueing the same release run, repeat harmlessly.
  retrySafe: true,
};

/**
 * The action of a release run's stage: a request the deployment subsystem authorizes on its own terms.
 *
 * Declared by `@buildasaas/deployment` beside the handler that performs it, and re-exported here so the
 * worker's producers and the deployment's registration cannot drift: the release run below and the
 * handler's binding use the same constants and the same `releaseRequestResource` label.
 */
export { REQUEST_DEPLOY_ACTION };

export interface ReleaseConfig {
  /** The deployment target a built product is released to. */
  projectId: string;
  service: string;
  environment: Environment;
  /** The image repository builds are tagged in; the tag is the build's run id. */
  repository: string;
  /** The deployment stage key the release run's stage uses (the first of `DEPLOYMENT_STAGES`). */
  deployStage: string;
  /** The Dockerfile used when a workspace brings none (read from `RELEASE_DOCKERFILE` at boot). */
  dockerfile?: string;
  /** Push each image to the registry its repository names (`RELEASE_PUSH=1`), for a target on another host. */
  push?: boolean;
}

/** Records a release request durably for the worker's dispatcher. */
export type ReleaseQueue = PendingRunSubmitter;

export interface ReleasePorts {
  builder: ImageBuilder;
  /** The directory a run's workspace lives in (the agent path's layout). */
  workspaceOf(runId: string): string;
  /** A run's own timeline; `PostgresEventLog` satisfies it. */
  events: { readByRun(runId: string): Promise<readonly { type: string; payload: unknown }[]> };
  queue: ReleaseQueue;
  /** The principal the release run acts as: the deployment's. */
  actor: string;
  /**
   * The worker's authorizer. A push leaves the host, so it is authorized as `egress` at the push — the
   * stage label cannot be the only thing that allowed it. Required, so a worker cannot be built with a
   * releasing configuration and no way to check it.
   */
  policy: Authorizer;
}

/**
 * The registry a repository reference pushes to. `ghcr.io/org/app` names `ghcr.io`; a reference with
 * no registry part (`app`, `buildasaas/app`) is Docker Hub, which is the registry Docker itself pushes
 * those references to. Named here rather than resolved, because this repository has no registry
 * configuration to resolve it from.
 */
export function registryHost(repository: string): string {
  const first = repository.split('/')[0] ?? '';
  return first.includes('.') || first.includes(':') || first === 'localhost' ? first : 'docker.io';
}

/** Authorizes the push's destination before anything is built, so a refusal costs no build. */
function authorizePush(policy: Authorizer, actor: string, repository: string): void {
  const host = registryHost(repository);
  const resource = `egress:${host}`;
  let decision: ReturnType<Authorizer['authorize']>;
  try {
    decision = policy.authorize({ actor, action: 'egress', resource, context: { trustLabel: 'untrusted' } });
  } catch {
    throw new StageOutcome('failed', `release: the policy check for egress on ${host} failed`);
  }
  if (decision.result !== 'allow') {
    throw new StageOutcome(
      'failed',
      `release: policy ${decision.result} for egress on ${host} — ${decision.reason}`,
    );
  }
}

/** The release run a build run's `package` stage queues. */
export function releaseRunIdFor(buildRunId: string): string {
  return `release-${buildRunId}`;
}

/**
 * The release configuration, from the environment. `undefined` unless `RELEASE_PROJECT_ID` is set: a worker
 * that does not release registers no `package` stage, so a build that asks for one fails loudly.
 */
export function loadReleaseConfig(env: NodeJS.ProcessEnv): ReleaseConfig | undefined {
  const projectId = (env.RELEASE_PROJECT_ID ?? '').trim();
  if (projectId === '') {
    return undefined;
  }
  const service = (env.RELEASE_SERVICE ?? '').trim();
  if (service === '') {
    throw new Error('RELEASE_SERVICE is required when RELEASE_PROJECT_ID is set');
  }
  const environment = (env.RELEASE_ENVIRONMENT ?? '').trim() || 'staging';
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    throw new Error(
      `RELEASE_ENVIRONMENT must be one of ${ENVIRONMENTS.join(', ')} (got '${environment}')`,
    );
  }
  const repository = (env.RELEASE_IMAGE_REPOSITORY ?? '').trim() || 'buildasaas/app';
  // Validated at boot: a repository Docker would refuse is refused here, not at the first release.
  imageTag(repository, 'boot');
  const dockerfilePath = (env.RELEASE_DOCKERFILE ?? '').trim();
  if (dockerfilePath !== '' && !existsSync(dockerfilePath)) {
    throw new Error(`RELEASE_DOCKERFILE names no file: ${dockerfilePath}`);
  }
  const push = (env.RELEASE_PUSH ?? '').trim();
  if (push !== '' && push !== '0' && push !== '1') {
    throw new Error(`RELEASE_PUSH must be 0 or 1 (got '${push}')`);
  }
  if (push === '1' && !repository.includes('/')) {
    // `app` alone would push to Docker Hub's library namespace, which is never what a release means.
    throw new Error(
      `RELEASE_PUSH=1 needs RELEASE_IMAGE_REPOSITORY to name a registry or namespace (got '${repository}')`,
    );
  }
  const deployStage =
    (env.DEPLOYMENT_STAGES ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .find((entry) => entry !== '') ?? 'deploy';
  return {
    projectId,
    service,
    environment: environment as Environment,
    repository,
    deployStage,
    ...(dockerfilePath === '' ? {} : { dockerfile: readFileSync(dockerfilePath, 'utf8') }),
    ...(push === '1' ? { push: true } : {}),
  };
}

/** Whether a run's timeline records its review stage as succeeded. */
function reviewSucceeded(events: readonly { type: string; payload: unknown }[]): boolean {
  return events.some((event) => {
    const payload = event.payload as { key?: unknown } | null;
    return event.type === 'stage.succeeded' && payload?.key === 'review';
  });
}

export function createPackageHandler(config: ReleaseConfig, ports: ReleasePorts): StageHandler {
  return {
    requiredAuthorization: { action: PACKAGE_STAGE_SPEC.action, resource: PACKAGE_STAGE_SPEC.resource },
    async run(context) {
      const buildRunId = context.runId;
      if (!reviewSucceeded(await ports.events.readByRun(buildRunId))) {
        throw new StageOutcome(
          'failed',
          `release: run '${buildRunId}' has no review stage that succeeded, so there is no verified build to release`,
        );
      }
      let built: Awaited<ReturnType<ImageBuilder['build']>>;
      if (config.push === true) {
        // Before the build, not after: a refused push must not spend the build either.
        authorizePush(ports.policy, ports.actor, config.repository);
      }
      try {
        built = await ports.builder.build({
          contextDir: ports.workspaceOf(buildRunId),
          tag: imageTag(config.repository, buildRunId),
          ...(config.dockerfile === undefined ? {} : { dockerfile: config.dockerfile }),
          ...(config.push === true ? { push: true } : {}),
        });
      } catch (error) {
        throw new StageOutcome(
          'failed',
          `release: the image could not be ${config.push === true ? 'built and pushed' : 'built'} — ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const release: ReleaseIdentity = {
        releaseId: buildRunId,
        artifactId: built.reference,
        digest: built.digest,
        source: built.reference,
        verification: { passed: true, reference: `run ${buildRunId}: its review stage succeeded` },
      };
      const releaseRunId = releaseRunIdFor(buildRunId);
      const target = `${config.projectId}/${config.environment}/${config.service}`;
      const request: RunRequest = {
        runId: releaseRunId,
        actor: ports.actor,
        kind: 'release',
        stages: [
          {
            key: config.deployStage,
            action: REQUEST_DEPLOY_ACTION,
            // The same label the deployment handler's binding derives from these params, so the release
            // run is not refused by the executor as a forged label.
            resource: releaseRequestResource(config.projectId, config.environment),
            params: {
              projectId: config.projectId,
              environment: config.environment,
              service: config.service,
              release,
            },
          },
        ],
      };
      const submission = await ports.queue.submit(request);
      return {
        detail:
          `Built ${built.reference} (sha256:${built.digest.slice(0, 12)}…, from ` +
          `${built.dockerfile === 'workspace' ? "the workspace's own Dockerfile" : 'the configured Dockerfile'}` +
          `${built.pushed ? ', pushed to its registry' : ''}); ` +
          `release run ${releaseRunId} ${submission === 'created' ? 'recorded for dispatch' : 'already recorded'} to deploy it to ${target}.`,
      };
    },
  };
}
