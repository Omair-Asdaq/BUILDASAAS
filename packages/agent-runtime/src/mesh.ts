import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';

import type { PolicyResult, TrustLabel } from '@buildasaas/shared-types';

import { MAX_REDTEAM_SCAN_CHARS, redTeam } from './adversarial.js';
import type { AgentCard, Artifact, MeshTask, PolicyBinding, TaskState } from './types.js';

/** Bound on retained task history: an unbounded log is a slow memory leak in a long-lived mesh. */
export const MAX_MESH_HISTORY = 1_000;

/**
 * What a dispatched worker is handed besides the task it was given.
 *
 * The signal is where a mesh stage's model and tool calls get their abort from: the worker forwards it
 * the same way a local stage handler forwards `StageContext.signal`. **Optional**, deliberately — a
 * worker written before this existed is still a valid worker, and the mesh does not depend on it
 * noticing: the dispatch itself settles the moment the signal fires, so a worker that ignores the
 * signal stops being *waited for* rather than being stopped. What it was already doing is unknown,
 * which is why an aborted stage is `unresolved` and never a success.
 */
export interface AgentDispatchOptions {
  signal?: AbortSignal;
}

export interface AgentWorker<TPayload = unknown, TResult = unknown> {
  card: AgentCard;
  handle(
    skillId: string,
    payload: TPayload,
    task: MeshTask<TPayload>,
    options?: AgentDispatchOptions,
  ): Promise<TResult>;
}

/**
 * The error an aborted dispatch raises. `name` is the standard `AbortError`, so a transport or a
 * provider adapter that already classifies aborts recognises it, and the message carries the reason
 * the cancellation carried — never an invented one.
 */
export class MeshAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AbortError';
  }
}

/** Why a signal fired, as text: the cancellation's own reason, never an invented one. */
function abortReason(signal: AbortSignal): string {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    return reason.message;
  }
  return typeof reason === 'string' && reason !== '' ? reason : 'no reason was given';
}

/**
 * Refuse to start more work once the dispatching run has been canceled. Exported because the
 * orchestrator has two calls after the producer's turn — the review round and its verifier fallback —
 * and "no further model call" has to hold at each of them, not only inside `dispatch`.
 */
export function throwIfAborted(signal: AbortSignal | undefined, what: string): void {
  if (signal?.aborted !== true) {
    return;
  }
  throw new MeshAbortedError(`${what} was aborted: ${abortReason(signal)}`);
}

/**
 * What the mesh asks policy about: the **card's** binding for the skill, with the input's resolved
 * trust. `actor` is the dispatching orchestrator, not the stage's label.
 */
export interface MeshAuthorizeRequest {
  actor: string;
  action: string;
  resource: string;
  context: { trustLabel: TrustLabel; provenanceId?: string };
}

/**
 * A policy decision, structurally. `PolicyEngine` from `@buildasaas/policy` satisfies this without the
 * mesh taking a dependency on it — the same shape-not-package rule the executor's `Authorizer` uses.
 */
export interface MeshPolicyDecision {
  result: PolicyResult;
  reason: string;
}

/** Read-only decisions are synchronous; a deployment that keeps its decisions durably may not be. */
export type MeshAuthorizer = (
  request: MeshAuthorizeRequest,
) => MeshPolicyDecision | Promise<MeshPolicyDecision>;

/**
 * Resolves the taint a provenance record was **written** with. Injected, never read from the request:
 * the same rule as the approval gate's `RoleResolver` (security review A1) — an actor's authority and
 * an input's trust are looked up, because a caller that can declare either has authority by assertion.
 *
 * `null` means the deployment has no record of that provenance, which is not the same as a record
 * saying `untrusted`: both resolve to untrusted, but only the missing *resolver* is a configuration
 * failure.
 */
export type ProvenanceResolver = (provenanceId: string) => Promise<TrustLabel | null>;

export interface AgentMeshOptions {
  /**
   * **Required**: a mesh built without a resolver is one where a `trusted` claim is unsubstantiable
   * by construction, so the guarantee that trust is resolved rather than declared would be
   * configuration-dependent. A deployment with no provenance store supplies
   * `() => Promise.resolve(null)`, which grants nothing — forgetting to configure trust cannot grant
   * it.
   */
  resolveProvenance: ProvenanceResolver;
  /**
   * **Required**: the policy decision for a dispatch. The mesh asks about the binding the **card**
   * declares for the skill, never about a label the dispatcher supplied, so privileged work cannot be
   * dispatched by describing it as a cheaper operation.
   *
   * Required for the same reason {@link AgentMeshOptions.resolveProvenance} is: a mesh that can be
   * built without an authorizer is one where "authorized before dispatch" is configuration-dependent.
   * A deployment with no policy engine supplies a function that denies, which stops every dispatch
   * rather than quietly permitting one.
   */
  authorize: MeshAuthorizer;
}

export interface DispatchInput<TPayload = unknown> {
  /** Only the orchestrator may dispatch. */
  from: string;
  to?: string;
  capability?: string;
  skillId: string;
  payload: TPayload;
  contextId?: string;
  /**
   * A **claim** about the input's trust, not a grant. `trusted` is honoured only when `provenanceId`
   * names a provenance this deployment recorded as trusted; every other case — no claim, no
   * provenance, no resolver, or a provenance recorded untrusted — resolves to `untrusted`. The
   * direction is deliberate: forgetting to configure trust cannot grant it.
   */
  trustLabel?: TrustLabel;
  /** The provenance record that substantiates a `trusted` claim. Without one, the claim is refused. */
  provenanceId?: string;
  kind?: string;
  /**
   * The binding the **stage** claims it needs. A claim, checked against the resolved card's declared
   * binding: a disagreement is refused before any agent runs, because a label cannot be allowed to
   * describe a privileged skill as a cheaper one. Absent, the card's binding is still what is
   * authorized — the field exists to catch a forged label, not to supply the authority.
   */
  authorization?: PolicyBinding;
  /**
   * The dispatching run's abort signal. On abort the dispatch settles as `canceled` and calls nothing
   * further; the worker is handed the same signal so its own model or tool call can stop too.
   */
  signal?: AbortSignal;
}

export interface HandoffResult<TResult = unknown> {
  task: MeshTask;
  artifact: Artifact;
  result: TResult;
}

/** Capabilities that change external state (Rule of Two: unreachable from untrusted input). */
export const PRIVILEGED_CAPABILITIES = ['deploy', 'git_push', 'change-external-state', 'use_secret'];

/**
 * Best-effort text for scanning. A payload that will not serialize (a cycle, or a BigInt) is rendered
 * with a bounded `inspect` rather than `String`, because `String` degrades a nested object to
 * `[object Object]` — which would let a red-team probe see nothing at exactly the crafted input most
 * likely to be hostile.
 */
function scanText(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  try {
    return JSON.stringify(payload) ?? '';
  } catch {
    return inspect(payload, { depth: 6, maxStringLength: MAX_REDTEAM_SCAN_CHARS });
  }
}

/**
 * The agent mesh: a secure set of well-behaved participants that discover each other by
 * capability, hand off typed artifacts, track an A2A-style task lifecycle, and propagate trust
 * labels. **Only the single orchestrator may dispatch** — specialists cannot call each other.
 */
export class AgentMesh {
  private readonly workers = new Map<string, AgentWorker>();
  private readonly history: MeshTask[] = [];

  constructor(
    readonly orchestratorId: string,
    private readonly clock: () => number = () => Date.now(),
    private readonly options: AgentMeshOptions,
  ) {}

  register(worker: AgentWorker): void {
    const existing = this.workers.get(worker.card.id);
    if (existing !== undefined) {
      throw new Error(`mesh: agent '${worker.card.id}' is already registered`);
    }
    if (worker.card.role === 'orchestrator' && worker.card.id !== this.orchestratorId) {
      throw new Error(`mesh: exactly one orchestrator is allowed (got '${worker.card.id}')`);
    }
    // Fail closed the other way too: the card sitting at `orchestratorId` must actually be the
    // orchestrator, else the mesh would be built with a non-orchestrator holding the dispatch role.
    if (worker.card.id === this.orchestratorId && worker.card.role !== 'orchestrator') {
      throw new Error(
        `mesh: the card at orchestratorId '${this.orchestratorId}' must have role 'orchestrator' (got '${worker.card.role}')`,
      );
    }
    // Independence is judged by the declared family, so a card that leaves it blank cannot be
    // admitted: an absent family is not "unknown, assume different" (Phase 3b).
    if (typeof worker.card.modelFamily !== 'string' || worker.card.modelFamily.trim() === '') {
      throw new Error(
        `mesh: agent '${worker.card.id}' has no declared modelFamily; independence cannot be judged`,
      );
    }
    this.workers.set(worker.card.id, worker);
  }

  cards(): AgentCard[] {
    return [...this.workers.values()].map((worker) => worker.card);
  }

  orchestrators(): AgentCard[] {
    return this.cards().filter((card) => card.role === 'orchestrator');
  }

  /** Capability discovery: which agents advertise this capability. */
  discover(capability: string): AgentCard[] {
    return this.cards().filter((card) => card.capabilities.includes(capability));
  }

  /**
   * Every reviewer permitted to review this producer's role, **regardless of family**: adversarial
   * roles (or roles they are allowed to review), excluding the producer itself. The family filter is
   * applied on top by {@link reviewersFor}; this is the whole candidate set, kept separate so a
   * same-family fallback can be named instead of being silently dropped.
   */
  allowedReviewersFor(producerId: string): AgentCard[] {
    const producer = this.workers.get(producerId)?.card;
    if (producer === undefined) {
      return [];
    }
    return this.cards()
      .filter((card) => card.id !== producer.id)
      .filter(
        (card) =>
          card.role === 'critic' ||
          card.role === 'red-team' ||
          card.reviewsRoles.includes(producer.role),
      );
  }

  /**
   * Independent reviewers for a producer: allowed reviewers **not** in the producer's declared model
   * family. Family is configuration, never inferred from a provider, a base URL or a model name.
   */
  reviewersFor(producerId: string): AgentCard[] {
    const producer = this.workers.get(producerId)?.card;
    if (producer === undefined) {
      return [];
    }
    return this.allowedReviewersFor(producerId).filter((card) => card.modelFamily !== producer.modelFamily);
  }

  /**
   * The reviewer to commission, and whether it is independent. An independent reviewer is preferred;
   * when none exists the first allowed reviewer is used and marked **not independent**. The caller
   * refuses such a review (it is never a pass) and records the degradation — "no second family" is a
   * fact it must be able to see, not a silent fallback to the producer's own family (Phase 3b).
   */
  reviewCandidateFor(producerId: string): { reviewer: AgentCard; independent: boolean } | undefined {
    const independent = this.reviewersFor(producerId)[0];
    if (independent !== undefined) {
      return { reviewer: independent, independent: true };
    }
    const fallback = this.allowedReviewersFor(producerId)[0];
    return fallback === undefined ? undefined : { reviewer: fallback, independent: false };
  }

  tasks(): readonly MeshTask[] {
    // A copy, so a caller cannot mutate the mesh's private history through the returned array.
    return [...this.history];
  }

  task(id: string): MeshTask | undefined {
    return this.history.find((task) => task.id === id);
  }

  /**
   * The policy binding a capability's card declares for a skill, or `undefined` when it declares none.
   * `RunExecutor` reads this **before** the effect claim, so a mesh stage with a missing or forged
   * binding is denied before anything is claimed rather than refused after a claim exists.
   */
  requiredAuthorization(capability: string, skillId: string): PolicyBinding | undefined {
    const card = this.discover(capability).find((entry) =>
      entry.skills.some((skill) => skill.id === skillId),
    );
    return card?.skills.find((skill) => skill.id === skillId)?.authorization;
  }

  async dispatch<TResult = unknown>(input: DispatchInput): Promise<HandoffResult<TResult>> {
    // A dispatch that starts after the run was canceled records nothing and calls nothing: there is no
    // in-flight work to describe, so there is no task to write and no outcome to invent.
    throwIfAborted(input.signal, `mesh: dispatch of '${input.skillId}'`);

    if (input.from !== this.orchestratorId) {
      throw new Error(`mesh: only the orchestrator ('${this.orchestratorId}') may dispatch (got '${input.from}')`);
    }

    // Fail closed: dispatch is only legitimate when the orchestrator is actually registered *as*
    // one. A mesh whose orchestratorId names an unregistered id has no dispatch authority at all;
    // accepting the string alone would let an operator run with a phantom orchestrator.
    const orchestrator = this.workers.get(this.orchestratorId);
    if (orchestrator === undefined || orchestrator.card.role !== 'orchestrator') {
      throw new Error(
        `mesh: orchestrator '${this.orchestratorId}' is not registered; dispatch is refused`,
      );
    }

    const target = this.resolveTarget(input);
    const contextId = input.contextId ?? randomUUID();

    const task: MeshTask = {
      id: randomUUID(),
      contextId,
      from: input.from,
      to: target.card.id,
      skillId: input.skillId,
      payload: input.payload,
      // Provisional and fail-closed: replaced by the substantiated label before any guard acts on it,
      // so even a reader that observes the task mid-await sees the safe value.
      trustLabel: 'untrusted',
      state: 'submitted',
      artifacts: [],
      error: null,
      createdAt: this.clock(),
      updatedAt: this.clock(),
    };
    this.history.push(task);
    // Bound the history: drop the oldest tasks rather than grow without limit. The current task is
    // always retained, so callers reading `tasks().at(-1)` still see it.
    if (this.history.length > MAX_MESH_HISTORY) {
      this.history.splice(0, this.history.length - MAX_MESH_HISTORY);
    }

    // Trust is resolved, never declared (security review A1's rule, applied to the label). A caller
    // may claim `trusted`, but the claim is honoured only against a provenance this deployment
    // recorded — so untrusted content cannot launder itself into a privileged agent by asserting its
    // own trust, and a dispatcher cannot declare its own authority.
    const trustLabel = await this.substantiateTrust(input, task);
    task.trustLabel = trustLabel;

    // Authority comes from the **card**, never from the label the stage carried. The card declares what
    // the skill really does; a request naming a different action/resource is refused, and an absent
    // declaration is refused too, so "no binding" can never be the cheaper path. Both refusals happen
    // before the payload is scanned and long before any agent, model or tool call.
    const binding = this.declaredBinding(target, input, task);
    const decision = await this.options.authorize({
      actor: input.from,
      action: binding.action,
      resource: binding.resource,
      context: {
        trustLabel,
        ...(input.provenanceId === undefined ? {} : { provenanceId: input.provenanceId }),
      },
    });
    // `require_approval` is a refusal here: the mesh has no approval inbox and no stage to hold, so
    // asking a human is not a state it can represent. Fail closed rather than dispatch while waiting.
    if (decision.result !== 'allow') {
      const detail = `policy ${decision.result} for ${binding.action} on ${binding.resource}: ${decision.reason}`;
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: dispatch to '${target.card.id}' refused — ${detail}`);
    }

    // Rule of Two: untrusted input may not drive external state change.
    if (trustLabel === 'untrusted' && target.card.capabilities.some((c) => PRIVILEGED_CAPABILITIES.includes(c))) {
      this.transition(task, 'rejected', 'untrusted input cannot be dispatched to a privileged agent');
      throw new Error(`mesh: rejected handoff of untrusted payload to privileged agent '${target.card.id}'`);
    }

    // Detection is not a control (R21). A privileged target is where a payload would do real damage,
    // so there the findings block the handoff instead of being returned for someone to read.
    if (target.card.capabilities.some((c) => PRIVILEGED_CAPABILITIES.includes(c))) {
      const blocking = redTeam({ kind: input.kind ?? input.skillId, content: scanText(input.payload) })
        .filter((finding) => finding.severity === 'high');
      if (blocking.length > 0) {
        const findings = blocking.map((finding) => `${finding.category}: ${finding.detail}`).join('; ');
        const detail = `red-team findings block a privileged handoff: ${findings}`;
        this.transition(task, 'rejected', detail);
        throw new Error(`mesh: rejected privileged handoff to '${target.card.id}' — ${detail}`);
      }
    }

    this.transition(task, 'working', null);
    try {
      const result = await this.settledOrAborted(
        target.handle(
          input.skillId,
          input.payload,
          task,
          input.signal === undefined ? undefined : { signal: input.signal },
        ),
        input.signal,
        task,
      );
      const artifactId = randomUUID();
      const artifact: Artifact = {
        id: artifactId,
        taskId: task.id,
        kind: input.kind ?? input.skillId,
        content: result,
        trustLabel,
        provenance: {
          id: randomUUID(),
          artifactId,
          sourceKind: 'agent',
          sourceUrl: null,
          ingestedAt: new Date(this.clock()).toISOString(),
          taint: trustLabel,
        },
      };
      task.artifacts.push(artifact);
      this.transition(task, 'completed', null);
      return { task, artifact, result: result as TResult };
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'unknown error';
      // An abort is not the agent failing: the dispatch was stopped, so the task says `canceled` and no
      // artifact is fabricated. Nothing is retried here — whether the agent's own work landed is
      // exactly what nobody can say, which is why the stage ends `unresolved` upstream.
      this.transition(task, input.signal?.aborted === true ? 'canceled' : 'failed', detail);
      throw error;
    }
  }

  /**
   * The binding the resolved card declares for this skill, checked against the request's claim.
   *
   * The skill is the typed unit of work, so the declaration belongs to it; the dispatcher's label is
   * checked *against* that declaration rather than trusted instead of it. This is the seam that stops a
   * privileged capability being dispatched as a cheap read.
   */
  private declaredBinding(
    target: AgentWorker,
    input: DispatchInput,
    task: MeshTask,
  ): PolicyBinding {
    const declared = target.card.skills.find((skill) => skill.id === input.skillId)?.authorization;
    if (declared === undefined) {
      const detail = `agent '${target.card.id}' declares no policy binding for skill '${input.skillId}'`;
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: missing policy binding — ${detail}`);
    }
    if (declared.action.trim() === '' || declared.resource.trim() === '') {
      // A blank binding would authorize nothing in name only: policy would be asked about an empty
      // action, which is not a claim anyone can review.
      const detail = `agent '${target.card.id}' declares an empty policy binding for skill '${input.skillId}'`;
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: malformed policy binding — ${detail}`);
    }
    const claimed = input.authorization;
    if (
      claimed !== undefined &&
      (claimed.action !== declared.action || claimed.resource !== declared.resource)
    ) {
      const detail =
        `the stage claims ${claimed.action} on ${claimed.resource}, but agent '${target.card.id}' ` +
        `declares ${declared.action} on ${declared.resource} for skill '${input.skillId}'`;
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: forged policy binding — ${detail}`);
    }
    return declared;
  }

  /**
   * Wait for the agent, but never past the caller's abort.
   *
   * This is the bound: the dispatch settles on the abort event — one event-loop turn, not the end of a
   * model call — and the abandoned promise is drained so a late rejection is not reported as unhandled
   * and its value (if it ever arrives) cannot be turned into an artifact. The worker is still handed
   * the signal; this only guarantees the mesh stops *waiting* when the worker does not stop itself.
   */
  private settledOrAborted<T>(
    work: Promise<T>,
    signal: AbortSignal | undefined,
    task: MeshTask,
  ): Promise<T> {
    if (signal === undefined) {
      return work;
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        work.catch(() => undefined);
        reject(
          new MeshAbortedError(
            `mesh: dispatch of '${task.skillId}' was aborted: ${abortReason(signal)}`,
          ),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      work.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          // A worker that rejects with something other than an Error still has to settle as one: the
          // dispatch's rejection is what the executor classifies, and it reads a message.
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  }

  /**
   * The label a dispatch actually carries. A `trusted` claim is honoured only when a provenance this
   * deployment recorded backs it; a claim that names no provenance at all is refused outright rather
   * than silently downgraded, because a claim quietly rewritten is a claim nobody can debug. The
   * resolver is a required dependency, so "no resolver" is not a state the mesh can be built in.
   */
  private async substantiateTrust<TPayload>(
    input: DispatchInput<TPayload>,
    task: MeshTask,
  ): Promise<TrustLabel> {
    if (input.trustLabel !== 'trusted') {
      return 'untrusted';
    }
    if (input.provenanceId === undefined) {
      const detail = 'a trusted dispatch must name the provenance that substantiates it';
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: refusing an unsubstantiated trusted dispatch — ${detail}`);
    }
    // The resolver answered: a provenance recorded untrusted, or one it has never seen, both read as
    // untrusted. That is a fact about the input, not a misconfiguration.
    return (await this.options.resolveProvenance(input.provenanceId)) === 'trusted' ? 'trusted' : 'untrusted';
  }

  private resolveTarget(input: DispatchInput): AgentWorker {
    if (input.to !== undefined) {
      const worker = this.workers.get(input.to);
      if (worker === undefined) {
        throw new Error(`mesh: unknown agent '${input.to}'`);
      }
      return worker;
    }
    if (input.capability !== undefined) {
      const candidate = this.discover(input.capability).find((card) =>
        card.skills.some((skill) => skill.id === input.skillId),
      );
      if (candidate === undefined) {
        throw new Error(`mesh: no agent advertises capability '${input.capability}' with skill '${input.skillId}'`);
      }
      const worker = this.workers.get(candidate.id);
      if (worker === undefined) {
        throw new Error(`mesh: agent '${candidate.id}' is not registered`);
      }
      return worker;
    }
    throw new Error('mesh: dispatch requires either `to` or `capability`');
  }

  private transition(task: MeshTask, state: TaskState, error: string | null): void {
    task.state = state;
    task.error = error;
    task.updatedAt = this.clock();
  }
}
