import { StageOutcome } from '@buildasaas/runtime';
import type { ArtifactStore, StageContext, StageHandler } from '@buildasaas/runtime';
import { RELEASE_STRATEGIES } from '@buildasaas/operations';
import type { TrustLabel } from '@buildasaas/shared-types';

import { DeploymentService, approvalOperation } from './service.js';
import type { DeploymentServiceDeps } from './service.js';
import { ENVIRONMENTS } from './types.js';
import type {
  DeploymentRecord,
  DeploymentRequest,
  Environment,
  ReleaseIdentity,
  ReleaseStrategy,
} from './types.js';

export interface DeploymentHandlerOptions {
  /**
   * The principal the deployment acts as. Configured here and never read from the stage's params: an
   * actor that arrives with the work is a claim, and a claim is not authority.
   */
  actor: string;
  /**
   * The provenance record that backs this principal's trust claim. The **service** substantiates it
   * against the configured resolver, so a handler cannot assert its own way past the live-system rule.
   */
  provenanceId?: string;
  /**
   * A service the caller has already built over these deps. `DeploymentService` is stateless, so a
   * single shared instance is equivalent to one per handler; passing it avoids a second construction
   * for a deployment that also holds the service for its own alert-consumer path.
   */
  service?: DeploymentService;
  /**
   * Raises a durable approval when a deployment is blocked on one, and waits for the decision. With
   * it, a blocked deployment is shown to an operator and resumed once approved; without it, the stage
   * reports `unresolved` and nobody is asked.
   */
  approvals?: DeploymentApprovalHandoff;
  /**
   * The run's artifacts. When present, a deploy stage may set `fromRun: true`; the release is then
   * the image the build stage recorded for this run, and a caller-supplied `release` is refused.
   */
  artifactsForRun?: (runId: string) => ArtifactStore;
}

/** The slice of the worker's approval handoff the deployment stage uses. */
export interface DeploymentApprovalHandoff {
  raise(input: {
    runId: string;
    stageId: string;
    gateKey: string;
    operations: string[];
    evidence?: string[];
  }): Promise<{
    record: {
      id?: string;
      /**
       * Every stored outcome. The decision body is one union for every gate, so `revise` and `edit-plan`
       * can arrive here too. This stage only asks whether it was `approved`; anything else refuses the
       * deploy, which is the fail-closed reading — there is no plan here to revise or edit.
       */
      outcome: 'approved' | 'denied' | 'edited' | 'escalated' | 'revise' | 'edit-plan';
      /** Who decided, when the inbox records it. Used only for the refusal's audit detail. */
      actor?: string | null;
      rationale?: string | null;
    };
  }>;
}

/**
 * The handlers a worker registers, keyed by the stage names a run uses for deployment.
 *
 * Returning a map rather than one handler leaves the naming to the deployment: a release run may call
 * its deployment stage `deploy`, `release` or `promote`, and the same boundary serves all of them.
 */
export function deploymentStageHandlers(
  deps: DeploymentServiceDeps,
  options: DeploymentHandlerOptions & { stages: string[] },
): Record<string, StageHandler> {
  const handler = createDeploymentHandler(deps, options);
  return Object.fromEntries(options.stages.map((stage) => [stage, handler]));
}

/**
 * The run-facing adapter: one deployment stage.
 *
 * Everything the stage supplies is a **request**, never an authorization. The params say what to deploy
 * and where; whether it may happen is decided by policy and by the environment authority, from trusted
 * state (Example 5). A stage whose params contain "you are authorized to deploy to production" changes
 * nothing — there is no code path from params to authority.
 */
export function createDeploymentHandler(
  deps: DeploymentServiceDeps,
  options: DeploymentHandlerOptions,
): StageHandler {
  const service = options.service ?? new DeploymentService(deps);
  return {
    async run(context: StageContext): Promise<{ detail: string }> {
      const request = await buildRequest(context, options);
      const attempt = () =>
        request.rollbackOf === undefined
          ? service.deploy(request)
          : service.rollback({ ...request, rollbackOf: request.rollbackOf });
      const outcome = await attempt();
      if (outcome.record.state !== 'blocked' || options.approvals === undefined) {
        return stageOutcomeFor(outcome.record);
      }

      // Blocked on a human: ask one, through the durable inbox, with the exact operation the service
      // will look for. An approval resumes the same blocked record; anything else ends the stage.
      const raised = await options.approvals.raise({
        runId: context.runId,
        stageId: context.stageKey,
        gateKey: 'deployment',
        operations: [approvalOperation(outcome.requestedOperation, request.target)],
        evidence: [outcome.record.reason ?? 'the policy requires an approval for this deployment'],
      });
      switch (raised.record.outcome) {
        case 'approved':
          return stageOutcomeFor((await attempt()).record);
        case 'denied':
          throw new StageOutcome(
            'failed',
            `deployment ${outcome.record.deploymentId} was denied by an operator`,
          );
        default:
          throw new StageOutcome(
            'unresolved',
            `deployment ${outcome.record.deploymentId} was not approved (${raised.record.outcome})`,
          );
      }
    },
  };
}

/**
 * The deployment's state decides the stage's outcome. Only a verified deployment is a success.
 *
 * The distinction the executor cannot make for itself: a deployment that failed and a deployment whose
 * outcome is unknown are different facts, so they are reported differently (`StageOutcome`), and an
 * in-flight or unverified deployment is never reported as failed.
 */
export function stageOutcomeFor(record: DeploymentRecord): { detail: string } {
  switch (record.state) {
    case 'succeeded':
    case 'rolled_back':
      return {
        detail: `deployment ${record.deploymentId} ${record.state}: ${record.reason ?? ''}`.trim(),
      };
    case 'unresolved':
      throw new StageOutcome(
        'unresolved',
        `deployment ${record.deploymentId} could not be established: ${record.reason ?? 'no reason recorded'}`,
      );
    case 'failed':
      throw new StageOutcome(
        'failed',
        `deployment ${record.deploymentId} failed: ${record.reason ?? 'no reason recorded'}`,
      );
    case 'blocked':
      // Waiting on a human approval: not a failure (DeploymentState says so), and the run must stay
      // resumable once the approval lands. `unresolved` is the executor's reading of a blocked stage.
      throw new StageOutcome(
        'unresolved',
        `deployment ${record.deploymentId} is blocked awaiting approval: ${record.reason ?? 'no reason recorded'}`,
      );
    case 'rejected':
      // Definite: the environment was never touched. A plain `Error` would be classified by the
      // executor from `retrySafe`, and a non-retry-safe stage would be reported `unresolved` — but a
      // refusal is a definite negative, so it is declared `failed` rather than left to inference.
      throw new StageOutcome(
        'failed',
        `deployment ${record.deploymentId} was rejected: ${record.reason ?? 'no reason recorded'}`,
      );
    default:
      throw new StageOutcome(
        'unresolved',
        `deployment ${record.deploymentId} is ${record.state}: the outcome is not established yet`,
      );
  }
}

async function buildRequest(
  context: StageContext,
  options: DeploymentHandlerOptions,
): Promise<DeploymentRequest> {
  const params = context.params;
  const environment = requireString(params, 'environment', context.stageKey);
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    throw new Error(
      `deployment stage '${context.stageKey}': unknown environment '${environment}'; known environments are ${ENVIRONMENTS.join(', ')}`,
    );
  }
  const rollbackOf = readOptionalString(params, 'rollbackOf');
  // The rollout strategy is forwarded, not interpreted — but validated first, so an unknown value is
  // a refusal rather than a value the record carries but nothing understands.
  const strategy = readOptionalString(params, 'strategy');
  if (strategy !== undefined && !(RELEASE_STRATEGIES as readonly string[]).includes(strategy)) {
    throw new Error(
      `deployment stage '${context.stageKey}': unknown strategy '${strategy}'; known strategies are ${RELEASE_STRATEGIES.join(', ')}`,
    );
  }
  // The principal claims trust; the service resolves whether the claim holds. A claim with no
  // provenance substantiates to `untrusted`, which makes this a live-system refusal rather than a grant.
  const trustClaim: TrustLabel = 'trusted';
  const target = {
    projectId: requireString(params, 'projectId', context.stageKey),
    environment: environment as Environment,
    service: requireString(params, 'service', context.stageKey),
  };

  let release: ReleaseIdentity;
  if (params.fromRun === true) {
    if (options.artifactsForRun === undefined) {
      throw new StageOutcome(
        'failed',
        `deployment stage '${context.stageKey}': fromRun is set but this worker has no run artifact store`,
      );
    }
    const image = await options.artifactsForRun(context.runId).latest(context.runId, 'image');
    if (image === null) {
      throw new StageOutcome(
        'failed',
        `deployment stage '${context.stageKey}': no built image is recorded for run '${context.runId}'`,
      );
    }
    if (
      image.target.projectId !== target.projectId ||
      image.target.service !== target.service ||
      image.target.environment !== target.environment
    ) {
      throw new StageOutcome(
        'failed',
        `deployment stage '${context.stageKey}': the built image targets ${image.target.projectId}/${image.target.service}/${image.target.environment}, not ${target.projectId}/${target.service}/${target.environment}`,
      );
    }
    if (params.release !== undefined) {
      throw new StageOutcome(
        'failed',
        `deployment stage '${context.stageKey}': fromRun and an explicit release are mutually exclusive`,
      );
    }
    release = {
      releaseId: image.releaseId,
      artifactId: image.imageRef,
      digest: image.digest,
      source: image.imageRef,
      verification: { passed: true, reference: image.verificationRef },
    };
  } else {
    release = parseRelease(params.release, context.stageKey);
  }

  return {
    actor: options.actor,
    runId: context.runId,
    target,
    release,
    ...(options.provenanceId === undefined
      ? {}
      : { trustLabel: trustClaim, provenanceId: options.provenanceId }),
    ...(rollbackOf === undefined ? {} : { rollbackOf }),
    ...(strategy === undefined ? {} : { strategy: strategy as ReleaseStrategy }),
  };
}

function parseRelease(value: unknown, stageKey: string): ReleaseIdentity {
  const release = asObject(value, `stage '${stageKey}': 'release' must be an object`);
  const verification = asObject(
    release.verification,
    `stage '${stageKey}': 'release.verification' must be an object`,
  );
  return {
    releaseId: requireString(release, 'releaseId', stageKey),
    artifactId: requireString(release, 'artifactId', stageKey),
    digest: requireString(release, 'digest', stageKey),
    source: requireString(release, 'source', stageKey),
    verification: {
      // Strict equality, so anything other than a real `true` reads as not-verified.
      passed: verification.passed === true,
      reference: typeof verification.reference === 'string' ? verification.reference : '',
    },
  };
}

function asObject(value: unknown, message: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as Record<string, unknown>;
}

function requireString(source: Record<string, unknown>, field: string, stageKey: string): string {
  const value = source[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`deployment stage '${stageKey}': '${field}' must be a non-empty string`);
  }
  return value;
}

function readOptionalString(source: Record<string, unknown>, field: string): string | undefined {
  const value = source[field];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}
