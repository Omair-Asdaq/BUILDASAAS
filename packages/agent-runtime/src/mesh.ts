import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';

import type { TrustLabel } from '@buildasaas/shared-types';

import { MAX_REDTEAM_SCAN_CHARS, redTeam } from './adversarial.js';
import type { AgentCard, Artifact, MeshTask, TaskState } from './types.js';

/** Bound on retained task history: an unbounded log is a slow memory leak in a long-lived mesh. */
export const MAX_MESH_HISTORY = 1_000;

export interface AgentWorker<TPayload = unknown, TResult = unknown> {
  card: AgentCard;
  handle(skillId: string, payload: TPayload, task: MeshTask<TPayload>): Promise<TResult>;
}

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
}

export interface HandoffResult<TResult = unknown> {
  task: MeshTask;
  artifact: Artifact;
  result: TResult;
}

/** Capabilities that change external state (Rule of Two: unreachable from untrusted input). */
export const PRIVILEGED_CAPABILITIES = ['deploy', 'git_push', 'change-external-state', 'use_secret'];

/**
 * The one skill the orchestrator commissions a review with (`Orchestrator.requestReview` dispatches this
 * id). A card that lists itself as a reviewer must declare it, or the review dispatch could never reach
 * it — checked at `register` so a mis-declared card is refused when the mesh is built, not when a run
 * needs it.
 */
export const REVIEW_SKILL = 'review-artifact';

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
    // A card that can be commissioned to review must declare the reviewing skill the reviewer dispatch
    // actually calls. Without this, dispatch's own card check (below) would refuse the reviewer and the
    // failure would surface as "reviewer returned no score" — a card defect reported as a model result.
    if (
      (worker.card.role === 'critic' || worker.card.role === 'red-team' || worker.card.reviewsRoles.length > 0) &&
      !worker.card.skills.some((skill) => skill.id === REVIEW_SKILL)
    ) {
      throw new Error(
        `mesh: reviewing agent '${worker.card.id}' does not declare skill '${REVIEW_SKILL}'; it could never be commissioned`,
      );
    }
    // Rule of Two, made unrepresentable rather than merely checked at dispatch: an agent that may take
    // untrusted input and also holds a privileged capability is one compromised input away from
    // external state change. `dispatch` already refuses an untrusted *payload* aimed at such an agent,
    // but that is a per-call check on a card that should never have existed. Refused at registration,
    // so no run can construct the combination (R22 — capabilities were declarative and unenforced).
    if (
      worker.card.trustInput === 'untrusted' &&
      worker.card.capabilities.some((c) => PRIVILEGED_CAPABILITIES.includes(c))
    ) {
      const privileged = worker.card.capabilities.filter((c) => PRIVILEGED_CAPABILITIES.includes(c));
      throw new Error(
        `mesh: agent '${worker.card.id}' may take untrusted input and holds privileged capability(ies) ${privileged.join(', ')}; the Rule of Two permits at most two of untrusted input, sensitive access and external state change`,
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

  async dispatch<TResult = unknown>(input: DispatchInput): Promise<HandoffResult<TResult>> {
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

    // A card is what an agent is allowed to do. Discovery already filters by `skill.id` along the
    // `capability` route, but the explicit `to` route named the agent and nothing else — so a skill the
    // target never declared still reached its handler. That is the difference between "this agent was
    // asked to do X" and "this agent can do X", and only the second should decide whether to call it.
    //
    // Checked first, and before the trust checks, because it is a structural fact about the card rather
    // than a judgement about the input: a privileged target would otherwise refuse an unlabelled payload
    // for the Rule-of-Two reason and never reveal that the skill was undeclared, so the card's scope
    // would still be unpoliced. Refused before the handler, so it cannot run even as a no-op.
    if (!target.card.skills.some((skill) => skill.id === input.skillId)) {
      const detail = `agent '${target.card.id}' does not declare skill '${input.skillId}'`;
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: refusing a dispatch to an undeclared skill — ${detail}`);
    }

    // Trust is resolved, never declared (security review A1's rule, applied to the label). A caller
    // may claim `trusted`, but the claim is honoured only against a provenance this deployment
    // recorded — so untrusted content cannot launder itself into a privileged agent by asserting its
    // own trust, and a dispatcher cannot declare its own authority.
    const trustLabel = await this.substantiateTrust(input, task);
    task.trustLabel = trustLabel;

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
      const result = await target.handle(input.skillId, input.payload, task);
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
      this.transition(task, 'failed', error instanceof Error ? error.message : 'unknown error');
      throw error;
    }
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
