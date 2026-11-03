import { StageOutcome } from '@buildasaas/runtime';
import type { StageBinding, StageContext, StageHandler } from '@buildasaas/runtime';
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

/**
 * The action of a release run's stage: a **request**, not a deploy. `DeploymentService` decides whether
 * the deployment happens, on `deploy`/`rollback`, from trusted state. Declared here, beside the handler
 * that performs it, so a producer cannot advertise one operation while the handler performs another.
 */
export const REQUEST_DEPLOY_ACTION = 'request_deploy';
export const REQUEST_ROLLBACK_ACTION = 'request_rollback';

/**
 * The resource a release request names: the deployment target the stage's params select.
 *
 * One function, used by both the registration below and the release producer
 * (`apps/worker/src/release.ts`), because the two have to agree: a producer that named a different
 * resource would have every release run refused by the executor before its handler ran.
 */
export function releaseRequestResource(projectId: string, environment: string): string {
  return `deployment:${projectId}:${environment}`;
}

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
}

/** The slice of the worker's approval handoff the deployment stage uses. */
export interface DeploymentApprovalHandoff {
  raise(input: {
    runId: string;
    stageId: string;
    gateKey: string;
    operations: string[];
    evidence?: string[];
  }): Promise<{ record: { outcome: 'approved' | 'denied' | 'edited' | 'escalated' } }>;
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
 *
 * The registration declares its operation as a **resolver** (`deploymentBinding`) rather than a static
 * action/resource: a deployment's target is in its params, so no fixed resource could be honest about
 * it. The binding closes the pre-handler gap — a stage labelled `read`, or one naming another project's
 * target, is refused by the executor before policy, approval, the effect claim and this body. It does
 * not replace the service: `DeploymentService` remains the authority for the real `deploy`/`rollback`,
 * authorizes the concrete operation from trusted state, checks the environment authority and a
 * fingerprint-bearing approval, and re-checks all of it immediately before the provider call.
 */
export function createDeploymentHandler(
  deps: DeploymentServiceDeps,
  options: DeploymentHandlerOptions,
): StageHandler {
  const service = options.service ?? new DeploymentService(deps);
  return {
    requiredAuthorization: deploymentBinding,
    async run(context: StageContext): Promise<{ detail: string }> {
      const request = buildRequest(context, options);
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
        operations: [approvalOperation(outcome.requestedOperation, request)],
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
 * The exact operation this registration would perform for a stage, derived from the params the body
 * itself reads — or `undefined` when it cannot be derived, which the executor treats as a refusal.
 *
 * Read in the body's own terms, deliberately: `projectId` and `environment` must be the non-empty
 * strings `buildRequest` requires, the environment must be one this package knows, and `rollbackOf` is
 * what selects `rollback` over `deploy` in `buildRequest`. A value the body would refuse is not
 * described as an operation here either, so a malformed target is denied before the claim and the body
 * rather than failing inside them.
 *
 * This is a **binding, not an authorization**: it says what the stage would do, so a caller cannot label
 * it something cheaper. Whether it may happen is still `DeploymentService`'s decision, from trusted
 * state, with the environment authority, the approval fingerprint and the pre-submission re-check.
 */
export function deploymentBinding(context: StageContext): StageBinding | undefined {
  const projectId = bindingString(context.params, 'projectId');
  const environment = bindingString(context.params, 'environment');
  if (projectId === undefined || environment === undefined) {
    return undefined;
  }
  if (!(ENVIRONMENTS as readonly string[]).includes(environment)) {
    return undefined;
  }
  // `readOptionalString` is the reader `buildRequest` uses, so a value it discards cannot select a
  // rollback here either.
  const rollbackOf = readOptionalString(context.params, 'rollbackOf');
  return {
    action: rollbackOf === undefined ? REQUEST_DEPLOY_ACTION : REQUEST_ROLLBACK_ACTION,
    resource: releaseRequestResource(projectId, environment),
  };
}

/**
 * A param read as `requireString` reads it: a non-empty string, untrimmed (the value the body would
 * use). Anything else is `undefined` — a resolver has to answer, so it must not throw where the body
 * would.
 */
function bindingString(source: Record<string, unknown>, field: string): string | undefined {
  const value = source[field];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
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

function buildRequest(context: StageContext, options: DeploymentHandlerOptions): DeploymentRequest {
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

  return {
    actor: options.actor,
    runId: context.runId,
    target: {
      projectId: requireString(params, 'projectId', context.stageKey),
      environment: environment as Environment,
      service: requireString(params, 'service', context.stageKey),
    },
    release: parseRelease(params.release, context.stageKey),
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
