import type { AuthorizeRequest } from '@buildasaas/policy';
import type { MemoryGovernor } from '@buildasaas/memory';
import type { AlertRule, AlertSink, Span, Tracer } from '@buildasaas/observability';
import type { PolicyDecision, RunKind, TrustLabel } from '@buildasaas/shared-types';

import type { ApprovalHandoff } from './agent-path.js';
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
   * Requests retry-safe handling. This caller-supplied value is not evidence of safety: the trusted
   * local handler must independently opt in before the executor releases a claim after an error.
   *
   * Without both declarations a failed body leaves the claim in place, because it may have applied
   * an effect before throwing. Mesh-dispatched and unannotated handlers are conservative by default.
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

/** Stage keys identify ledger effects, so one run must never assign the same key twice. */
export function assertValidRunStages(stages: unknown): void {
  if (!Array.isArray(stages) || stages.length === 0 || stages.length > 100) {
    throw new Error('run must contain at least one stage and no more than 100 stages');
  }
  const seen = new Set<string>();
  for (const stage of stages as readonly unknown[]) {
    if (stage === null || typeof stage !== 'object' || !('key' in stage) ||
        typeof stage.key !== 'string' || stage.key.trim() === '' || stage.key.length > 200) {
      throw new Error('run stage must have a nonempty key of at most 200 characters');
    }
    if (seen.has(stage.key)) throw new Error(`run contains duplicate stage key '${stage.key}'`);
    seen.add(stage.key);
  }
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
  runId: string;
  stageKey: string;
  /** Run-level scope supplied by the caller; it is not independently authenticated. */
  productId?: string;
  /** Earlier stages skipped in this delivery because their effects were already recorded. */
  replayedStageKeys?: readonly string[];
  /** Earlier stages that succeeded in this delivery, including replayed effects. */
  completedStageKeys?: readonly string[];
  params: Record<string, unknown>;
  span: Span;
  /**
   * The attempt's abort signal: it fires when a cancellation is requested while this body runs, and the
   * handler forwards it to the calls it makes. **Optional**, and a handler that ignores it is still a
   * valid handler — a custom port written before this existed cannot be forced to honour it, so the
   * guarantee is that built-in paths forward it, not that every port does. Neither `SandboxRunner` nor
   * `ModelGateway` can be aborted by it unless the handler passes it on.
   */
  signal?: AbortSignal;
  /**
   * The internal actions a human approved for **this** stage attempt, and nothing else: the actions
   * `StageHandler.internalActions` declared, set only after the stage-level `policy` approval was
   * `approved` and the stage re-authorized. A per-invocation read-only set, built by the executor for
   * one attempt and gone with it.
   *
   * An internal `require_approval` for one of these actions is satisfied by that approval
   * (`coveredByStageApproval`); every other internal decision is untouched — a `deny`, a kill switch and
   * an undeclared action all still stop the work. It is **not** a lease, not a per-operation approval
   * and not a grant that survives the stage, and it is only ever built from an approval: a stage whose
   * declared actions the policy allows without asking carries none.
   */
  approvedActions?: ReadonlySet<string>;
  /**
   * The claim owner generated for **this** stage attempt. It fences the ledger row; built-in handlers
   * also derive provider idempotency keys from it, so a retry of the same logical provider call carries
   * the same key while a new attempt carries a new one. It is not a secret and not a lease.
   */
  fenceToken?: string;
}

/** The policy action and resource a handler registration binds itself to. */
export interface StageBinding {
  action: string;
  resource: string;
}

/**
 * The binding a handler performs **for this attempt**, derived from the stage context the executor is
 * about to use — the same params the body will receive.
 *
 * A handler whose operation depends on its params (a deployment's target, for instance) cannot state
 * one static resource honestly: a fixed value would either be wrong or refuse a legitimate stage. This
 * lets the registration compute the exact operation from the params, so a stage label that disagrees
 * with the work is still refused before policy, approval, the effect claim and the body.
 *
 * Returning `undefined` is a **refusal, not a pass**: it says the registration could not establish what
 * this stage would do, and the executor denies the stage rather than running it on the caller's label.
 */
export type StageBindingResolver = (context: StageContext) => StageBinding | undefined;

export interface StageHandler {
  /**
   * Trusted handler registration can bind its policy decision to the operation it performs — either a
   * fixed declaration, or a resolver the executor calls once per attempt with the stage context. A run
   * request must match the resolved values; it cannot turn a sensitive handler into a permitted `read`
   * by supplying different stage metadata. A resolver that answers `undefined` refuses the stage.
   * Handlers without this binding retain the legacy behavior (see `readOnly` for module-loaded ones).
   */
  requiredAuthorization?: StageBinding | StageBindingResolver;
  /**
   * An explicit assertion that this handler performs **no effect**: no model call, no write, no sandbox
   * command, no egress, no deployment. It is what a handler loaded from `WORKER_HANDLERS` declares
   * instead of a binding, and the loader refuses a module handler that declares neither — a module has
   * to say what it does. The executor enforces nothing for it: `readOnly` is a declaration, not a
   * proof, so a handler that also supplies `requiredAuthorization` is bound by that.
   */
  readOnly?: true;
  /**
   * The stage parameter that names the **run's** project scope (`projectId` for the built-in agent and
   * research paths). Trusted registration declares it so the executor can reject a stage whose supplied
   * project disagrees with the run's product *before* policy, approval, the effect claim or the body.
   *
   * Absent for handlers whose params carry a different project (the deployment handler's `projectId` is
   * the deploy *target*, not the run's scope) and for every custom handler: an undeclared param is not
   * inspected, so registering one is unchanged.
   */
  requiredProjectParam?: string;
  /**
   * The internal policy actions this handler's body performs — `model_call`, `write`, `sandbox_exec`,
   * `egress`, `web_fetch`. Trusted registration names them so the **one** stage-level approval can say
   * what it covers: the executor appends them to the approval it raises for the stage, and an `approved`
   * answer is what puts them on the attempt's `StageContext.approvedActions`.
   *
   * They are also probed at the stage boundary. A stage the policy **allows** outright — a `read` stage
   * under a `write` threshold — is not thereby permission for the effects its body performs, so each
   * declared action is authorized once, with the stage's actor, context and resource: a `deny` denies the
   * stage before its claim and body, and a hold becomes that one stage approval instead of a failure
   * inside the body. An allowed stage whose declaration is allowed too is unchanged.
   *
   * Declare only what the body can do: a stage approval satisfies an internal `require_approval` for
   * exactly these action names (not per resource, not per call), and a probe asks about them even when
   * this attempt's params mean the body would never perform one — so an over-broad declaration is both a
   * grant the human did not read and a way to have a stage denied it could have run. Absent or empty —
   * every custom handler, `WORKER_HANDLERS` module and mesh dispatch, and each research stage that checks
   * nothing internally — keeps the previous behaviour: an internal `require_approval` fails the stage.
   */
  internalActions?: readonly string[];
  /** Trusted registration asserts that repeating this handler cannot duplicate an external effect. */
  retrySafe?: boolean;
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
 * The policy action/resource a mesh stage's **card** declares for a capability and skill. Read from
 * the mesh, never from the stage request: the request's label is a claim, and a claim that disagrees
 * with the card is refused before any effect exists.
 */
export interface MeshStageBinding {
  action: string;
  resource: string;
}

/** Structural interface satisfied by `@buildasaas/agent-runtime`'s `Orchestrator`. */
export interface MeshOrchestrator {
  /**
   * The binding the resolved card declares for a capability and skill, or `undefined` when it declares
   * none. The executor denies a mesh stage whose binding is absent or disagrees with the stage's own
   * action/resource — **before** policy, approval, the effect claim and the dispatch — so a forged
   * label cannot reach an agent and a refused one cannot leave a stalled claim behind.
   *
   * Optional in the type for compatibility with a custom mesh port, and deliberately not a bypass: a
   * port that omits it cannot authorize a mesh stage's declaration, so every mesh stage is denied
   * rather than quietly dispatched on the caller's label. Implement it to make mesh dispatch possible.
   */
  requiredAuthorization?(capability: string, skillId: string): MeshStageBinding | undefined;
  runStage(stage: {
    id: string;
    capability: string;
    skillId: string;
    payload: unknown;
    /** The stage's own binding, forwarded so the mesh can refuse a label the card disagrees with. */
    authorization?: MeshStageBinding;
    /** A claim, substantiated by the mesh against its own resolver — each boundary checks for itself. */
    trustLabel?: TrustLabel;
    provenanceId?: string;
    kind?: string;
    /**
     * The attempt's abort signal. The mesh settles the dispatch on it: on abort no further agent call
     * starts and the stage ends `unresolved`, never as a success and never with a fabricated artifact.
     */
    signal?: AbortSignal;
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
   * Optional prepared delivery boundary. The implementation must compare the request to durable
   * intent and the configured queue atomically, and record a pending cancellation with its audit
   * event before returning `canceled`. `refused` must not mutate the named run. Absent retains the
   * legacy start behavior; worker bootstrap configures it only in experimental strict mode.
   */
  boundStart?: (request: RunRequest, attempt?: number) => Promise<'started' | 'canceled' | 'refused'>;
  /** Optional matching terminal boundary; it must atomically persist the verdict and its terminal event. */
  boundFinish?: (request: RunRequest, status: RunVerdict, reason?: string, attempt?: number) => Promise<void>;
  /** Atomic legacy terminal boundary; preStart must only close a pending row with cancellation recorded. */
  atomicFinish?: (request: RunRequest, status: RunVerdict, reason?: string, attempt?: number, preStart?: boolean) => Promise<void>;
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
  /**
   * When present, a stage the policy holds for a human (`require_approval`) is raised in the durable
   * inbox and waited on: approved, it is authorized again with the approval on its context, and the
   * internal actions its handler declared become the attempt's `StageContext.approvedActions`; denied, the
   * stage is `denied`; undecided, it stays `blocked`. Absent, a held stage is `blocked` and nobody is
   * asked, so the run ends `unresolved` with nothing an operator could approve. A stage the policy allows
   * but whose declared internal action it holds is held the same way — one decision, naming the stage and
   * the action.
   */
  approvals?: ApprovalHandoff;
  /**
   * The product the **durable run record** holds for a run, or `null` when it holds none. Present, the
   * executor refuses a request whose `productId` disagrees with it before any stage runs — so a queue
   * payload edited after the intent row was written cannot move the run to another product.
   *
   * Optional because it is a store read the runtime does not otherwise need; absent, the claim is only
   * compared with what the request itself says, and that weaker fact is documented rather than implied.
   */
  runProductOf?: (runId: string) => Promise<string | null>;
  /**
   * When present, the authenticated actor must be authorized to use the run's `productId` before any
   * stage is authorized, claimed or run. The API enforces the same allowlist at submission; this is the
   * worker boundary, so a queue payload or a row edited after submission cannot move the run into a
   * project the operator does not own. `productId` is `undefined` for an unscoped run, which a configured
   * authorizer may refuse. Absent, scope remains the documented caller-supplied claim.
   */
  authorizeProject?: (input: {
    actor: string;
    productId: string | undefined;
  }) => boolean | Promise<boolean>;
}
