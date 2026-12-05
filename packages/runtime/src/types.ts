import type { AuthorizeRequest } from '@buildasaas/policy';
import type { MemoryGovernor } from '@buildasaas/memory';
import type { AlertRule, AlertSink, Span, Tracer } from '@buildasaas/observability';
import type { PolicyDecision, RunKind, TrustLabel } from '@buildasaas/shared-types';

import type { EffectLedger } from './effects.js';
import type { RunStore, RunVerdict } from './run-store.js';

/** A single stage of a run: what it does, and under what authority. */
export interface StageSpec {
  key: string;
  /** The action the policy engine authorizes, e.g. `sandbox_exec`. */
  action: string;
  resource: string;
  params?: Record<string, unknown>;
  /**
   * When both `capability` and `skillId` (or just `capability`) are set and an orchestrator is
   * wired, the stage is dispatched through the agent mesh instead of a local handler.
   */
  capability?: string;
  skillId?: string;
  /**
   * Declares that re-running this stage's body cannot duplicate an external effect — a read, or a
   * write keyed so that repeating it is harmless.
   *
   * Only a stage that declares this is retried after its body throws: the claim is released so the
   * retry may re-attempt it. Without the declaration a failed body leaves the claim in place and the
   * stage is reported `unresolved`, because the body may have applied an effect before throwing and
   * re-running it could duplicate that effect. The safe behaviour is the default; retrying is an
   * explicit statement by whoever wrote the stage.
   */
  retrySafe?: boolean;
  /**
   * A **claim** about the trust of the input this stage derives from, not a grant. `trusted` is
   * honoured only when `provenanceId` resolves (through `RunExecutorDeps.resolveProvenance`) to a
   * record the deployment marked trusted; every other case — no claim, no provenance, no resolver, or
   * a provenance recorded untrusted — is treated as `untrusted`. It is passed to the policy engine as
   * well as the mesh, so a live-system action derived from untrusted input is refused before it runs
   * (R18–R20).
   */
  trustLabel?: TrustLabel;
  /**
   * Reference to the provenance record backing a `trusted` claim. Origin: `Artifact.provenance.id`,
   * or a `provenance` row written by ingestion. Recorded with the policy decision and used to
   * substantiate the claim — without it, `trusted` is not substantiated and reads as untrusted.
   */
  provenanceId?: string;
}

/**
 * Resolves the taint a provenance record was **written** with, from the deployment's own store.
 *
 * Structural, and declared here rather than imported: `@buildasaas/runtime` must not depend on the
 * package that persists provenance, matching `MeshOrchestrator` below. `null` means no such record.
 */
export type ProvenanceResolver = (provenanceId: string) => Promise<TrustLabel | null>;

/**
 * The resolver for a deployment that keeps no provenance records: it knows nothing, so every
 * `trusted` claim reads as untrusted. Spelled out at each construction site rather than defaulted,
 * so "this boundary has no provenance store" is a visible decision instead of an absence.
 */
export const NO_PROVENANCE: ProvenanceResolver = () => Promise.resolve(null);

export interface RunRequest {
  runId: string;
  actor: string;
  kind: RunKind;
  productId?: string;
  stages: StageSpec[];
}

/**
 * `unresolved` is not a failure: it means the effect was applied and the system could not record
 * that fact. Reporting it as `failed` would assert something the system cannot know, and reporting
 * it as `succeeded` would hide a lost record (audit F2).
 */
export type StageStatus = 'succeeded' | 'failed' | 'blocked' | 'denied' | 'unresolved';

export interface StageResult {
  key: string;
  action: string;
  status: StageStatus;
  decision: PolicyDecision;
  detail: string;
}

export interface RunResult {
  runId: string;
  /** `unresolved` when a stage's effect outcome is unknown — not a failure (audit F2). */
  status: RunVerdict;
  stages: StageResult[];
  traceId: string;
}

export interface StageContext {
  /** The run's recorded product; stage parameters cannot override workspace ownership. */
  productId?: string;
  runId: string;
  stageKey: string;
  params: Record<string, unknown>;
  span: Span;
}

export interface StageHandler {
  run(context: StageContext): Promise<{ detail: string }>;
}

/** Delivery metadata for one execution attempt. */
export interface ExecuteOptions {
  /**
   * The delivery number, `0` for the first. Recorded on the run-level events so that a redelivery is
   * distinguishable from a second run in the audit trail (R57).
   */
  attempt?: number;
  /**
   * False when the caller will redeliver this run if it throws. The executor then leaves the run open
   * on a throw instead of recording `unresolved`: the run store keeps the first verdict, so closing
   * it here would make a successful retry unable to record its real outcome. Defaults to true.
   */
  finalAttempt?: boolean;
}

/** Minimal append-only sink; `PostgresEventLog` satisfies this structurally. */
export interface EventSink {
  append(input: {
    actor: string;
    type: string;
    payload: unknown;
    at?: string;
  }): Promise<{ seq: number; hash: string }>;
}

export interface Authorizer {
  authorize(request: AuthorizeRequest): PolicyDecision;
}

/**
 * The slice of the durable approval inbox the executor uses.
 *
 * Structural, so `apps/worker`'s `DurableApprovalHandoff` satisfies it without `@buildasaas/runtime`
 * depending on the worker. Raising writes the pending row an operator decides and waits for that
 * decision; without one a `require_approval` verdict has no human path and the run ends unresolved.
 */
export interface StageApprovalHandoff {
  raise(input: {
    runId: string;
    stageId: string;
    gateKey: string;
    operations: string[];
    evidence?: string[];
  }): Promise<{
    record: {
      id: string;
      /**
       * Every stored outcome. `revise` and `edit-plan` can reach this gate as well as the plan's
       * clarification: the decision body is the same union everywhere. This gate only asks whether it
       * was `approved`, so anything else is not-run — which is the fail-closed reading, and the reason
       * the two new values are listed here rather than being silently narrowed away.
       */
      outcome: 'approved' | 'denied' | 'edited' | 'escalated' | 'revise' | 'edit-plan';
      actor?: string | null;
      role?: string | null;
      rationale?: string | null;
    };
  }>;
}

/** Structural interface satisfied by `@buildasaas/agent-runtime`'s `Orchestrator`. */
export interface MeshOrchestrator {
  runStage(stage: {
    id: string;
    capability: string;
    skillId: string;
    payload: unknown;
    /** A claim, substantiated by the mesh against its own resolver — each boundary checks for itself. */
    trustLabel?: TrustLabel;
    provenanceId?: string;
    kind?: string;
  }): Promise<{ producerId: string; reviewerId: string; score: number; accepted: boolean }>;
}

export interface RunExecutorDeps {
  tracer: Tracer;
  policy: Authorizer;
  eventLog: EventSink;
  handlers: Record<string, StageHandler>;
  /** When present, stages carrying a `capability` are executed through the mesh. */
  orchestrator?: MeshOrchestrator;
  /**
   * When present, the run retrieves a minimized knowledge context once before its stages. Advisory:
   * a retrieval failure is logged and the run continues.
   */
  memory?: MemoryGovernor;
  /**
   * When present, a stage whose policy verdict is `require_approval` raises a durable approval naming
   * the exact action and resource, waits for a human, and continues on approval. Without it the stage
   * is recorded `blocked` and the run ends `unresolved` — an honest dead end, but a dead end.
   */
  approvals?: StageApprovalHandoff;
  /**
   * The effect ledger. **Required**, not optional: the guarantee that a redelivered job cannot apply
   * the same effect twice (R6/R7) is only real if there is no configuration in which the ledger is
   * absent. Making it optional made the guarantee optional, so the unsafe configuration is removed
   * from the type rather than discouraged by a comment.
   */
  effects: EffectLedger;
  /**
   * The durable run record. **Required** for the same reason: a run that leaves no record cannot be
   * told apart from one that never started, before or after a failure (audit R55, R56).
   */
  runs: RunStore;
  /**
   * When present, the alert rules get a reader (R39/R40): rules are evaluated at the end of the run
   * and every fired alert is sent here. Advisory — a failing sink never fails the run.
   */
  alerts?: AlertSink;
  /** Rules evaluated at the end of a run. Defaults to the error-span rule. */
  alertRules?: readonly AlertRule[];
  /**
   * Resolves a provenance id to the taint the deployment **recorded** for it, or `null` when it has
   * no record of it. **Required**, not optional: a run boundary that can be built without a resolver
   * is one where a `trusted` claim is unsubstantiable by construction, so the guarantee that trust is
   * resolved rather than declared (R18–R20) would be configuration-dependent. With the field required
   * the unsafe configuration is unrepresentable. A deployment with no provenance store supplies
   * `() => Promise.resolve(null)`, which grants nothing.
   */
  resolveProvenance: ProvenanceResolver;
}
