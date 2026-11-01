import { createHash, randomUUID } from 'node:crypto';

import { KPI } from '@buildasaas/observability';
import type { AlertSeverity, AlertSink } from '@buildasaas/observability';
import type { AuthorizeRequest, PolicyContext } from '@buildasaas/policy';
import type { Authorizer, EventSink } from '@buildasaas/runtime';
import type { TrustLabel } from '@buildasaas/shared-types';

import { ProviderRejection } from './errors.js';
import { preflight } from './preflight.js';
import type { DeploymentProvider } from './provider.js';
import { IN_FLIGHT_DEPLOYMENT_STATES } from './types.js';
import type {
  DeploymentKey,
  DeploymentPatch,
  DeploymentRecord,
  DeploymentRequest,
  DeploymentState,
  DeploymentStore,
  Environment,
  ProvenanceResolver,
  RollbackMechanism,
  RollbackRequest,
} from './types.js';
import { verifyDeployment } from './verify.js';
import type { SmokeCheck } from './verify.js';

/**
 * Answers from the approval system's own records — never from the request.
 *
 * This is the A1 rule (`packages/approvals/src/gate.ts`): a caller that can declare its own approval
 * has approval by assertion. There is deliberately no `approvedBy` field on a deployment request.
 */
export type ApprovalChecker = (input: {
  runId: string;
  operations: string[];
}) => Promise<{ approved: boolean; by: string | null }>;

/**
 * Which environments a principal may deploy into, answered from trusted state.
 *
 * This is what makes "authorized for development" different from "authorized for production". The
 * policy engine answers *whether an action may be attempted at all* — from allowlists, kill switches
 * and breakers — and it keys on the action, so it cannot tell `deploy`-to-staging from
 * `deploy`-to-production. A capability has to be resolved per environment, and by the same rule as the
 * approval gate's `RoleResolver`: from the deployment's own records, never from the request.
 *
 * Absent, nothing is authorized. That is the fail-closed direction, and it is deliberate: an
 * unconfigured deployment should refuse rather than assume.
 */
export type EnvironmentAuthority = (input: {
  actor: string;
  projectId: string;
}) => Promise<Environment[]>;

export interface DeploymentServiceDeps {
  provider: DeploymentProvider;
  policy: Authorizer;
  store: DeploymentStore;
  /** The append-only audit log (`EventSink` is satisfied structurally by `PostgresEventLog`). */
  events: EventSink;
  /** Which environments this principal may deploy into. Absent means none (see `EnvironmentAuthority`). */
  environments?: EnvironmentAuthority;
  /**
   * Substantiation for the request's trust claim. Without it the claim is not honoured and reads
   * `untrusted`, which makes a live-system action a refusal (R18–R20) — the same rule the run executor
   * applies to a stage's `trustLabel`.
   */
  resolveProvenance?: ProvenanceResolver;
  approvals?: ApprovalChecker;
  /** The behavioural check, when the deployment has one. Absent means it is recorded `not-run`. */
  smoke?: SmokeCheck;
  /** Where a failed or unknown deployment is announced. Advisory: a failing sink never fails a deploy. */
  alerts?: AlertSink;
  now?: () => number;
  idFactory?: () => string;
}

export interface DeploymentOutcome {
  record: DeploymentRecord;
  requestedOperation: 'deploy' | 'rollback';
}

function keyOf(request: DeploymentRequest): DeploymentKey {
  return {
    projectId: request.target.projectId,
    environment: request.target.environment,
    service: request.target.service,
    releaseId: request.release.releaseId,
    digest: request.release.digest,
  };
}

function isInFlight(state: DeploymentState): boolean {
  return (IN_FLIGHT_DEPLOYMENT_STATES as readonly string[]).includes(state);
}

/**
 * The exact operation an approval for this deployment must name. One definition, shared by the check
 * that reads approvals and the handoff that raises them, so the two cannot drift apart.
 */
export function approvalOperation(
  operation: 'deploy' | 'rollback',
  request: DeploymentRequest,
): string {
  const action = {
    version: 1, operation, actor: request.actor, runId: request.runId ?? null,
    target: { projectId: request.target.projectId, environment: request.target.environment, service: request.target.service },
    release: { releaseId: request.release.releaseId, artifactId: request.release.artifactId, digest: request.release.digest,
      source: request.release.source, verification: { passed: request.release.verification.passed, reference: request.release.verification.reference } },
    strategy: request.strategy ?? null, rollbackOf: request.rollbackOf ?? null,
    trustLabel: request.trustLabel ?? null, provenanceId: request.provenanceId ?? null,
  };
  const fingerprint = createHash('sha256').update(JSON.stringify(action)).digest('hex');
  const summary = { projectId: action.target.projectId, environment: action.target.environment, service: action.target.service,
    releaseId: action.release.releaseId, artifactId: action.release.artifactId, digest: action.release.digest,
    strategy: action.strategy, rollbackOf: action.rollbackOf };
  return `${operation} ${JSON.stringify(summary)} (action-sha256:${fingerprint})`;
}

function snapshotRequest<T extends DeploymentRequest>(request: T): T {
  return { ...request, target: { ...request.target },
    release: { ...request.release, verification: { ...request.release.verification } } };
}

/**
 * The deployment subsystem: authorize, prepare, deploy, verify, record — or refuse, or leave the
 * outcome explicitly unknown.
 *
 * It owns the deployment lifecycle and nothing else. It does not build, research, administer
 * infrastructure, or execute arbitrary commands: everything it needs from a deployment mechanism is
 * stated in `DeploymentProvider`, so no provider syntax reaches this file.
 *
 * It **returns** its records rather than throwing: a caller may use it directly, and translating a
 * deployment's state into a run stage's outcome is the run's business, not the subsystem's.
 */
export class DeploymentService {
  constructor(private readonly deps: DeploymentServiceDeps) {}

  deploy(request: DeploymentRequest): Promise<DeploymentOutcome> {
    return this.perform(snapshotRequest(request), 'deploy');
  }

  /** A rollback is a deployment whose release is the previous known-good one, performed as supported. */
  rollback(request: RollbackRequest): Promise<DeploymentOutcome> {
    return this.perform(snapshotRequest(request), 'rollback');
  }

  private async perform(
    request: DeploymentRequest,
    operation: 'deploy' | 'rollback',
  ): Promise<DeploymentOutcome> {
    const at = this.timestamp();

    // 1. The subsystem's own record decides what a repeat means. This is the idempotency mechanism:
    //    there is no provider guarantee to lean on, and a redelivered job must not deploy twice.
    const existing = await this.deps.store.findByKey(keyOf(request));
    if (existing !== null && this.repeats(request, existing)) {
      await this.event(
        request,
        'deployment.repeated',
        existing,
        `already recorded as '${existing.state}'`,
      );
      return { record: existing, requestedOperation: operation };
    }

    // 2. Record the intent before anything with an effect (R55's rule). A refusal therefore still leaves
    //    a durable answer to "who authorised this?" — which is nobody.
    //
    //    The insert is also the claim. A store enforces one in-flight deployment per identity, so if
    //    another delivery won the race between the lookup above and here, the loser reports the winner's
    //    record instead of surfacing a constraint violation as a deployment failure.
    let record: DeploymentRecord;
    try {
      record = await this.open(request, existing, operation, at);
    } catch (error) {
      const raced = await this.deps.store.findByKey(keyOf(request));
      if (raced === null) {
        throw error;
      }
      await this.event(
        request,
        'deployment.repeated',
        raced,
        `another delivery holds this deployment ('${raced.state}')`,
      );
      return { record: raced, requestedOperation: operation };
    }

    // 3. Authority, before any provider call. The request's trust label is a *claim*: what policy sees
    //    is the substantiated one, resolved from a provenance record this deployment holds.
    const trustLabel = await this.substantiateTrust(request);

    //    An approval is looked up from the approval system's records, never asserted by the request. It
    //    is what turns "a human must confirm this" into a decision the policy can actually make: every
    //    live-system action is also irreversible, so without it every deploy would sit at `blocked`
    //    forever, and the policy would never see the confirmation the approval represents.
    const approval = await this.approvalFor(request, operation);
    const decision = this.deps.policy.authorize(
      authorizeRequestOf(request, operation, trustLabel, approval.approved),
    );
    if (decision.result === 'deny') {
      record = await this.transition(request, record, 'rejected', decision.reason);
      return { record, requestedOperation: operation };
    }

    // 3b. The principal's capability for *this* environment. Policy cannot answer this: it keys on the
    //     action, so allowing `deploy` at all would otherwise allow it anywhere.
    const authorized = await this.authorizedEnvironments(request);
    if (!authorized.includes(request.target.environment)) {
      const reason =
        authorized.length === 0
          ? `'${request.actor}' holds no capability for any environment, so the deployment is refused`
          : `'${request.actor}' is not authorised for environment '${request.target.environment}' (authorised: ${authorized.join(', ')})`;
      record = await this.transition(request, record, 'rejected', reason);
      return { record, requestedOperation: operation };
    }

    // 3c. A gate that still says "a human must decide" is only satisfied by a recorded approval.
    if (decision.result === 'require_approval' && !approval.approved) {
      record = await this.transition(
        request,
        record,
        'blocked',
        `${decision.reason}; no approval is recorded for this deployment`,
      );
      return { record, requestedOperation: operation };
    }
    if (approval.approved) {
      await this.event(
        request,
        'deployment.approved',
        record,
        `approved by ${approval.by ?? 'unknown'}`,
      );
    }

    // 4. Preflight. Consumes the release's verification; never re-runs it.
    const report = preflight({
      target: request.target,
      release: request.release,
      provider: this.deps.provider,
      // A rollback's target is the release being returned to, and it is checked as strictly as the
      // release being deployed — including whether the provider can return to it at all.
      ...(operation === 'rollback' ? { rollbackTo: request.release } : {}),
    });
    await this.deps.store.update(record.deploymentId, { findings: report.findings });
    if (!report.ok) {
      const failed = report.findings
        .filter((finding) => !finding.ok)
        .map((finding) => finding.detail);
      record = await this.transition(
        request,
        record,
        'rejected',
        `preflight refused: ${failed.join('; ')}`,
        {
          findings: report.findings,
        },
      );
      return { record, requestedOperation: operation };
    }

    // 5. Deploy. The split between a provider that answered and one that did not is the whole point:
    //    only the first may be recorded as a failure.
    record = await this.transition(
      request,
      record,
      operation === 'rollback' ? 'rollback_pending' : 'preparing',
      null,
      { findings: report.findings },
    );
    record = await this.transition(request, record, 'deploying', null);

    // The earlier decision preceded asynchronous preflight and record writes. Refresh the trusted
    // inputs, then check policy immediately before the provider effect; a refusal is not a provider error.
    const latestApproval = await this.approvalFor(request, operation);
    const latestEnvironments = await this.authorizedEnvironments(request);
    const latestTrust = await this.substantiateTrust(request);
    if (!latestEnvironments.includes(request.target.environment)) {
      record = await this.transition(request, record, 'rejected', 'deployment authority no longer permits this environment');
      return { record, requestedOperation: operation };
    }
    let finalDecision: ReturnType<Authorizer['authorize']>;
    try {
      finalDecision = this.deps.policy.authorize(authorizeRequestOf(request, operation, latestTrust, latestApproval.approved));
    } catch {
      record = await this.transition(request, record, 'rejected', 'deployment policy check failed before submission');
      return { record, requestedOperation: operation };
    }
    if (finalDecision.result !== 'allow') {
      record = await this.transition(request, record, finalDecision.result === 'deny' ? 'rejected' : 'blocked',
        `before submission: ${finalDecision.reason}`);
      return { record, requestedOperation: operation };
    }

    let providerDeploymentId: string;
    try {
      const submitted = await this.submit(request, operation, record.deploymentId);
      providerDeploymentId = submitted.providerDeploymentId;
      record = await this.transition(request, record, 'deploying', null, {
        providerDeploymentId,
        mechanism: submitted.mechanism,
      });
    } catch (error) {
      const reason = describe(error);
      if (error instanceof ProviderRejection) {
        // The provider answered. That is evidence, and it says the deployment did not happen.
        record = await this.transition(
          request,
          record,
          'failed',
          `the provider refused: ${reason}`,
        );
        await this.alert(`deployment failed: ${describeTarget(request)}`, record);
        return { record, requestedOperation: operation };
      }
      // It did not answer. Whether the environment changed is unknown, and saying otherwise would be a
      // claim the subsystem cannot support (Example 3).
      record = await this.transition(
        request,
        record,
        'unresolved',
        `the provider did not answer (${reason}): whether the deployment happened is unknown`,
      );
      await this.alert(`deployment outcome unknown: ${describeTarget(request)}`, record);
      return { record, requestedOperation: operation };
    }

    // 6. Verification against the actual environment, not against the provider's return value.
    record = await this.transition(request, record, 'verifying', null, { providerDeploymentId });
    const verification = await verifyDeployment(
      this.deps.provider,
      { target: request.target, release: request.release, providerDeploymentId },
      this.deps.smoke,
    );

    if (verification.outcome === 'verified') {
      const final: DeploymentState = operation === 'rollback' ? 'rolled_back' : 'succeeded';
      record = await this.transition(
        request,
        record,
        final,
        `verified: ${summarize(verification)}`,
        {
          verification,
        },
      );
      await this.event(request, 'deployment.verified', record, record.reason ?? 'verified', {
        verification,
        // The monitoring handoff (R26). Naming the signal and the KPI is the smallest honest form of
        // it: there is no metric consumer in this repository yet, so the gap is documented rather than
        // claimed (docs/DEPLOYMENT.md).
        monitoring: {
          kpi: KPI.deployFailures,
          watch: {
            projectId: request.target.projectId,
            environment: request.target.environment,
            service: request.target.service,
            releaseId: request.release.releaseId,
            digest: request.release.digest,
          },
        },
      });
      return { record, requestedOperation: operation };
    }

    if (verification.outcome === 'failed') {
      record = await this.transition(
        request,
        record,
        'failed',
        `applied but did not verify: ${summarize(verification)}`,
        { verification },
      );
      await this.alert(`deployment did not verify: ${describeTarget(request)}`, record);
      return { record, requestedOperation: operation };
    }

    record = await this.transition(
      request,
      record,
      'unresolved',
      `could not be verified: ${summarize(verification)}`,
      { verification },
    );
    await this.alert(`deployment unverified: ${describeTarget(request)}`, record);
    return { record, requestedOperation: operation };
  }

  /**
   * A repeat is a request where repeating it would either duplicate an effect or ask a question that
   * has already been answered. A `blocked` record is *not* a repeat — it is waiting for a human, and
   * the same record is resumed rather than replaced.
   *
   * A **rollback** is measured against the deployment it reverts, not against the release it returns
   * to. Returning to a release that succeeded earlier is exactly what "known-good" means, so treating
   * that earlier success as a repeat of this rollback would make the rollback a no-op — the request
   * would be answered with a record of the *original* deployment and the environment would be left
   * running the release that failed. Proven by `service.test.ts`'s "a rollback to a release that
   * succeeded earlier is performed, not answered as a repeat".
   */
  private repeats(request: DeploymentRequest, record: DeploymentRecord): boolean {
    if (record.state === 'blocked') {
      return false;
    }
    if (isInFlight(record.state)) {
      return true;
    }
    if (request.rollbackOf !== undefined && record.rollbackOf !== request.rollbackOf) {
      return false;
    }
    // 'succeeded' and 'unresolved' must never be re-deployed — one because it is done, the other
    // because the environment may already have changed and re-running could duplicate it. 'failed' and
    // 'rejected' never touched the environment, so a new attempt is legitimate.
    return (
      record.state === 'succeeded' ||
      record.state === 'unresolved' ||
      record.state === 'rolled_back'
    );
  }

  /** Continue the blocked record when one exists; otherwise write the intent before any provider call. */
  private async open(
    request: DeploymentRequest,
    existing: DeploymentRecord | null,
    operation: 'deploy' | 'rollback',
    at: string,
  ): Promise<DeploymentRecord> {
    if (existing !== null && existing.state === 'blocked') {
      return existing;
    }
    const record: DeploymentRecord = {
      deploymentId: this.deps.idFactory?.() ?? randomUUID(),
      runId: request.runId ?? null,
      target: request.target,
      release: request.release,
      strategy: request.strategy ?? null,
      rollbackOf: request.rollbackOf ?? null,
      mechanism: null,
      state: 'requested',
      reason: null,
      provider: this.deps.provider.name,
      providerDeploymentId: null,
      findings: [],
      verification: null,
      createdAt: at,
      updatedAt: at,
    };
    await this.deps.store.create(record);
    await this.event(request, 'deployment.requested', record, `${operation} requested`);
    return record;
  }

  private async transition(
    request: DeploymentRequest,
    record: DeploymentRecord,
    state: DeploymentState,
    reason: string | null,
    patch: DeploymentPatch = {},
  ): Promise<DeploymentRecord> {
    await this.deps.store.update(record.deploymentId, { ...patch, state, reason });
    const updated: DeploymentRecord = {
      ...record,
      ...patch,
      state,
      reason,
      updatedAt: this.timestamp(),
    };
    // Announced only when the state actually changes: recording a field (the provider's handle, say)
    // is not an event, and two audit lines for one transition would make the trail harder to read.
    if (record.state !== state) {
      await this.event(request, `deployment.${state}`, updated, reason ?? state);
    }
    return updated;
  }

  /**
   * Ask the provider to act. A rollback is performed as the provider actually supports it: a traffic
   * switch where one exists, otherwise a **new deployment of a known-good artifact**, which is recorded
   * as `redeploy-artifact` so it is never read as an atomic rollback (R25, Example 4).
   */
  private async submit(
    request: DeploymentRequest,
    operation: 'deploy' | 'rollback',
    deploymentId: string,
  ): Promise<{ providerDeploymentId: string; mechanism: RollbackMechanism | null }> {
    const providerRequest = {
      // The record's own id is the provider's deployment id. Deriving it from `runId` (or the rollback
      // source, or the service name) made two deployments of the same run/rollback share a handle, so a
      // provider that keys on it could not tell them apart.
      deploymentId,
      target: request.target,
      release: request.release,
    };

    if (operation !== 'rollback') {
      const deployed = await this.deps.provider.deploy(providerRequest);
      return { providerDeploymentId: deployed.providerDeploymentId, mechanism: null };
    }

    const capability = this.deps.provider.capabilities().rollback;
    if (capability === 'none') {
      // Unreachable in practice: preflight refuses this first. Kept so the two cannot drift apart.
      throw new ProviderRejection('the provider exposes no rollback mechanism');
    }
    if (capability === 'traffic-switch') {
      const switched = await this.deps.provider.rollback(providerRequest);
      return { providerDeploymentId: switched.providerDeploymentId, mechanism: 'traffic-switch' };
    }
    const redeployed = await this.deps.provider.deploy(providerRequest);
    return {
      providerDeploymentId: redeployed.providerDeploymentId,
      mechanism: 'redeploy-artifact',
    };
  }

  /** Resolved, never declared: an authority that is absent, or that fails, authorises nothing. */
  private async authorizedEnvironments(request: DeploymentRequest): Promise<Environment[]> {
    const authority = this.deps.environments;
    if (authority === undefined) {
      return [];
    }
    try {
      return await authority({ actor: request.actor, projectId: request.target.projectId });
    } catch {
      return [];
    }
  }

  /**
   * The trust the authorization decision is argued from. `trusted` is honoured only when the request
   * claims it **and** names a provenance this deployment recorded as trusted; every other case — no
   * claim, no provenance, no resolver, a record saying untrusted — reads `untrusted`, so silence is
   * never a grant. Identical to `RunExecutor.substantiateTrust`, deliberately.
   */
  private async substantiateTrust(request: DeploymentRequest): Promise<TrustLabel> {
    if (request.trustLabel !== 'trusted') {
      return 'untrusted';
    }
    const resolve = this.deps.resolveProvenance;
    if (request.provenanceId === undefined || resolve === undefined) {
      return 'untrusted';
    }
    try {
      return (await resolve(request.provenanceId)) === 'trusted' ? 'trusted' : 'untrusted';
    } catch {
      return 'untrusted';
    }
  }

  private async approvalFor(
    request: DeploymentRequest,
    operation: 'deploy' | 'rollback',
  ): Promise<{ approved: boolean; by: string | null }> {
    const checker = this.deps.approvals;
    if (checker === undefined || request.runId === undefined) {
      return { approved: false, by: null };
    }
    try {
      return await checker({
        runId: request.runId,
        operations: [approvalOperation(operation, request)],
      });
    } catch {
      // An approval system that cannot answer has not approved anything.
      return { approved: false, by: null };
    }
  }

  /**
   * Audit. Carries who, what, project, environment, release, action, result and the verification — and
   * never a credential: nothing secret is in scope of this subsystem, and the log is append-only.
   */
  private async event(
    request: DeploymentRequest,
    type: string,
    record: DeploymentRecord | null,
    detail: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.deps.events.append({
      actor: request.actor,
      type,
      payload: {
        deploymentId: record?.deploymentId ?? null,
        runId: request.runId ?? null,
        projectId: request.target.projectId,
        environment: request.target.environment,
        service: request.target.service,
        releaseId: request.release.releaseId,
        artifactId: request.release.artifactId,
        digest: request.release.digest,
        source: request.release.source,
        verificationRef: request.release.verification.reference,
        state: record?.state ?? null,
        rollbackOf: record?.rollbackOf ?? null,
        mechanism: record?.mechanism ?? null,
        detail,
        ...extra,
      },
    });
  }

  /** Advisory: a monitoring sink that fails must not fail, or change, the deployment. */
  private async alert(message: string, record: DeploymentRecord): Promise<void> {
    const sink = this.deps.alerts;
    if (sink === undefined) {
      return;
    }
    const severity: AlertSeverity = 'critical';
    try {
      await sink.raise({
        rule: 'deployment.outcome',
        severity,
        message,
        ...(record.runId === null ? {} : { runId: record.runId }),
      });
    } catch {
      // Deliberately swallowed, exactly as the run executor treats its alert sink: the outcome is
      // already durable in the deployment record and the event log.
    }
  }

  private timestamp(): string {
    return new Date(this.deps.now?.() ?? Date.now()).toISOString();
  }
}

function authorizeRequestOf(
  request: DeploymentRequest,
  operation: 'deploy' | 'rollback',
  trustLabel: TrustLabel,
  confirmed: boolean,
): AuthorizeRequest {
  const context: PolicyContext = {
    productId: request.target.projectId,
    trustLabel,
    // The confirmation the policy asks for is the approval record, resolved by the caller — not a flag
    // the request carries about itself. The same record answers an approval threshold (R23).
    ...(confirmed ? { irreversibleConfirmed: true, approved: true } : {}),
    ...(request.provenanceId === undefined ? {} : { provenanceId: request.provenanceId }),
  };
  return {
    actor: request.actor,
    action: operation === 'rollback' ? 'rollback' : 'deploy',
    resource: `${request.target.projectId}:${request.target.environment}`,
    context,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

function describeTarget(request: DeploymentRequest): string {
  return `${request.target.service} in ${request.target.environment} (${request.release.releaseId})`;
}

function summarize(verification: { checks: readonly { name: string; outcome: string }[] }): string {
  return verification.checks.map((check) => `${check.name}=${check.outcome}`).join(', ');
}
