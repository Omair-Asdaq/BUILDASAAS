import { inspect } from 'node:util';

import type { MemoryGovernor, RetrievalContext, RetrievalRole } from '@buildasaas/memory';
import type { TrustLabel } from '@buildasaas/shared-types';

import type { Verifier } from './adversarial.js';
import { throwIfAborted, type AgentMesh } from './mesh.js';
import { splitPlan } from './model-backed.js';
import type { Artifact, PolicyBinding } from './types.js';

export interface ReviewerPolicy {
  criteria: string[];
  repeats: number;
  granularity: number;
  acceptThreshold: number;
}

export const DEFAULT_REVIEWER_POLICY: ReviewerPolicy = {
  criteria: ['specification', 'output', 'errors'],
  repeats: 4,
  granularity: 10,
  acceptThreshold: 0.6,
};

export interface StageSpec {
  id: string;
  capability: string;
  skillId: string;
  payload: unknown;
  to?: string;
  /** A claim, not a grant: the mesh substantiates it against its own provenance resolver. */
  trustLabel?: TrustLabel;
  provenanceId?: string;
  kind?: string;
  /**
   * The binding the stage claims it needs, forwarded so the mesh can refuse it when it disagrees with
   * what the resolved card declares. Absent, the card's declaration is still what is authorized.
   */
  authorization?: PolicyBinding;
  /**
   * The dispatching run's abort signal. On abort no further agent call starts and the producer or
   * review round in flight settles as stopped — never as a success and never with a fabricated
   * artifact. **Optional**: a caller with no cancellation to report supplies none.
   */
  signal?: AbortSignal;
}

export interface StageOutcome {
  stageId: string;
  producerId: string;
  reviewerId: string;
  score: number;
  accepted: boolean;
  /**
   * Whether the review came from a **different declared model family**. A same-family review is
   * refused (`accepted: false`) and named here, so a caller cannot mistake it for a passed review
   * (Phase 3b).
   */
  independent: boolean;
  /** Why the review reached its verdict — including "same-family, not independent". */
  reviewDetail: string;
  artifact: Artifact;
}

export interface ReviewResult {
  reviewerId: string;
  score: number;
  accepted: boolean;
  independent: boolean;
  detail: string;
}

export interface OrchestratorOptions {
  reviewerPolicy?: ReviewerPolicy;
  maxTokens?: number;
  /**
   * Layered memory (optional). The orchestrator is the only writer: it retrieves context before a
   * stage, observes the outcome, and feeds the review verdict back. Memory is advisory — a memory
   * failure never fails a stage.
   */
  memory?: MemoryGovernor;
  /** Project the run belongs to, recorded on observations so they can become project knowledge. */
  projectId?: string;
}

/**
 * The single Orchestrator: it overlooks the whole mesh. It decomposes goals, routes every task
 * (specialists cannot dispatch), commissions an independent reviewer for every artifact,
 * reconciles conflicts, and gates advancement.
 */
export class Orchestrator {
  readonly id: string;
  private readonly policy: ReviewerPolicy;
  private readonly maxTokens: number;
  private readonly memory: MemoryGovernor | undefined;
  private readonly projectId: string | undefined;
  private spent = 0;

  /** The verifier parameter is retained for API compatibility; unguarded fallback is disabled. */
  constructor(
    private readonly mesh: AgentMesh,
    _verifier: Verifier,
    options: OrchestratorOptions = {},
  ) {
    this.id = mesh.orchestratorId;
    const configuredPolicy = options.reviewerPolicy ?? DEFAULT_REVIEWER_POLICY;
    if (!Number.isFinite(configuredPolicy.acceptThreshold) ||
        configuredPolicy.acceptThreshold < 0 || configuredPolicy.acceptThreshold > 1) {
      throw new Error('orchestrator: reviewer acceptance threshold must be between 0 and 1');
    }
    this.policy = { ...configuredPolicy, criteria: [...configuredPolicy.criteria] };
    this.maxTokens = options.maxTokens ?? Number.POSITIVE_INFINITY;
    this.memory = options.memory;
    this.projectId = options.projectId;
  }

  /**
   * Decompose a goal into ordered stages (deterministic placeholder for a planner). Reuses the same
   * split the model planner falls back to, so the two can never drift apart.
   */
  plan(goal: string): string[] {
    return splitPlan(goal);
  }

  /**
   * The policy binding the resolved card declares for a capability and skill, or `undefined` when it
   * declares none. `RunExecutor` reads this **before** the effect claim, so a mesh stage whose binding
   * is missing or forged is denied before an effect exists rather than refused after one was claimed.
   */
  requiredAuthorization(capability: string, skillId: string): PolicyBinding | undefined {
    return this.mesh.requiredAuthorization(capability, skillId);
  }

  /** Route one stage to a specialist, then commission an independent review of the result. */
  async runStage(stage: StageSpec): Promise<StageOutcome> {
    const signal = stage.signal;
    throwIfAborted(signal, `orchestrator: stage '${stage.id}'`);
    // Preserve the original request before retrieval or a producer can mutate caller-owned input.
    const originalTask: unknown = structuredClone(stage.payload);
    const injected = await this.retrieveContext(stage);
    // Retrieval is advisory and may take a moment; a cancellation that arrived during it means no
    // agent work starts at all, and no budget is charged for work that will not happen.
    throwIfAborted(signal, `orchestrator: stage '${stage.id}'`);
    // Charge before the work runs: charging after dispatch let an over-budget payload do real work
    // and only then fail, so the budget gate was advisory rather than enforcing.
    this.charge(originalTask);
    const { artifact, task } = await this.mesh.dispatch({
      from: this.id,
      capability: stage.capability,
      skillId: stage.skillId,
      payload: withRetrievalContext(structuredClone(originalTask), injected?.context),
      ...(stage.to === undefined ? {} : { to: stage.to }),
      ...(stage.trustLabel === undefined ? {} : { trustLabel: stage.trustLabel }),
      ...(stage.provenanceId === undefined ? {} : { provenanceId: stage.provenanceId }),
      ...(stage.kind === undefined ? {} : { kind: stage.kind }),
      ...(stage.authorization === undefined ? {} : { authorization: stage.authorization }),
      ...(signal === undefined ? {} : { signal }),
    });

    // The review is a second round of agent work, not a bookkeeping step: a canceled run starts none of
    // it, so no reviewer is called on an artifact whose stage was stopped.
    throwIfAborted(signal, `orchestrator: review of stage '${stage.id}'`);
    const review = await this.requestReview(artifact, task.to, { task: originalTask, ...(signal === undefined ? {} : { signal }) });
    throwIfAborted(signal, `orchestrator: learning for stage '${stage.id}'`);
    await this.recordLearning(stage, task.to, review, injected?.servedIds ?? []);
    return {
      stageId: stage.id,
      producerId: task.to,
      reviewerId: review.reviewerId,
      score: review.score,
      accepted: review.accepted,
      independent: review.independent,
      reviewDetail: review.detail,
      artifact,
    };
  }

  /**
   * Only the orchestrator commissions reviews. The reviewer agent is dispatched as a mesh task (so it
   * appears in the run tree); if it does not return a score, the review is refused.
   *
   * **A cancellation is not a reviewer failure.** An aborted dispatch is rethrown.
   *
   * **Family difference is enforced, not assumed.** An independent reviewer (a different declared
   * family) is preferred. When none exists the best allowed reviewer is used and the review is
   * *refused* — never a pass — with the degradation recorded as "same-family, not independent". A
   * reviewer with no declared family cannot reach here: `register` refuses such a card.
   */
  async requestReview(
    artifact: Artifact,
    producerId: string,
    options: { signal?: AbortSignal; task?: unknown } = {},
  ): Promise<ReviewResult> {
    const signal = options.signal;
    throwIfAborted(signal, `orchestrator: review of '${producerId}'`);
    const candidate = this.mesh.reviewCandidateFor(producerId);
    if (candidate === undefined) {
      throw new Error(
        `orchestrator: no independent reviewer available for '${producerId}', and no same-family reviewer either`,
      );
    }
    if (!candidate.independent) {
      return {
        reviewerId: candidate.reviewer.id,
        score: 0,
        accepted: false,
        independent: false,
        detail: `same-family, not independent (family '${candidate.reviewer.modelFamily}')`,
      };
    }
    const reviewer = candidate.reviewer;

    let dispatched: number | undefined;
    let dispatchFailure = 'reviewer returned no score';
    try {
      if (artifact.content === undefined || artifact.content === null) {
        throw new Error('artifact has no content to review');
      }
      if (options.task === undefined || options.task === null) {
        throw new Error('original task is unavailable for review');
      }
      // Review the work itself. A copy prevents the reviewer from mutating the produced artifact.
      // Uncloneable content fails closed rather than being silently replaced by a partial rendering.
      const content: unknown = structuredClone(artifact.content);
      const originalTask: unknown = structuredClone(options.task);
      const handoff = await this.mesh.dispatch({
        from: this.id,
        to: reviewer.id,
        skillId: 'review-artifact',
        kind: 'review',
        payload: { artifactId: artifact.id, kind: artifact.kind, content, task: originalTask },
        ...(signal === undefined ? {} : { signal }),
      });
      dispatched = extractScore(handoff.result);
    } catch (error) {
      if (signal?.aborted === true) {
        throw error;
      }
      dispatched = undefined;
      dispatchFailure = error instanceof Error ? error.message : 'reviewer dispatch failed';
    }

    if (dispatched !== undefined) {
      return {
        reviewerId: reviewer.id,
        score: dispatched,
        accepted: dispatched >= this.policy.acceptThreshold,
        independent: true,
        detail: `independent review by '${reviewer.id}' (score ${dispatched.toFixed(3)})`,
      };
    }

    // A verifier may call an external model and has no policy boundary here. Running it after a
    // denied or failed dispatch would bypass that refusal, and its self-review cannot be accepted.
    throwIfAborted(signal, `orchestrator: review refusal for '${producerId}'`);
    return {
      reviewerId: reviewer.id,
      score: 0,
      accepted: false,
      independent: false,
      detail: `review unavailable (${dispatchFailure}); review refused`,
    };
  }

  /** Reconcile conflicting outputs — never a silent merge; the decision is recorded. */
  reconcile(candidates: readonly { id: string; score: number }[]): { decision: string; rationale: string } {
    if (candidates.length === 0) {
      throw new Error('orchestrator: nothing to reconcile');
    }
    const ranked = [...candidates].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const winner = ranked[0];
    if (winner === undefined) {
      throw new Error('orchestrator: nothing to reconcile');
    }
    return {
      decision: winner.id,
      rationale: `highest verifier score (${winner.score.toFixed(3)}) among ${candidates.length} candidates`,
    };
  }

  /** Progress signal: halt a long stage when the verifier score stops improving. */
  progressHalted(scores: readonly number[]): boolean {
    if (scores.length < 2) {
      return false;
    }
    for (let i = 1; i < scores.length; i += 1) {
      if ((scores[i] ?? 0) > (scores[i - 1] ?? 0)) {
        return false;
      }
    }
    return true;
  }

  gate(outcomes: readonly StageOutcome[]): { advanced: boolean; reason: string } {
    const rejected = outcomes.filter((outcome) => !outcome.accepted);
    return rejected.length === 0
      ? { advanced: true, reason: 'all stages accepted' }
      : { advanced: false, reason: `${rejected.length} stage(s) failed review` };
  }

  spentTokens(): number {
    return this.spent;
  }

  private charge(payload: unknown): void {
    let size: number;
    try {
      size = JSON.stringify(payload ?? '').length;
    } catch {
      // A payload holding a cycle or a BigInt cannot be serialized; fall back to a bounded inspection
      // so the charge never throws and an unserializable payload cannot skip the budget by accident.
      size = inspect(payload, { depth: 6, maxStringLength: 4_000 }).length;
    }
    this.spent += Math.max(1, Math.ceil(size / 4));
    if (this.spent > this.maxTokens) {
      throw new Error(`orchestrator: token budget exceeded (${this.spent}/${this.maxTokens})`);
    }
  }

  /**
   * Advisory: a retrieval failure returns `undefined` rather than failing the stage. The served
   * knowledge ids are returned alongside the context so the outcome can reinforce exactly what the
   * stage was given — `feedback` matches on knowledge ids, not on mesh artifact ids.
   */
  private async retrieveContext(
    stage: StageSpec,
  ): Promise<{ context: RetrievalContext; servedIds: string[] } | undefined> {
    if (this.memory === undefined) {
      return undefined;
    }
    try {
      // R62 — the stage's context is scoped to the orchestrator's project; with no project id only
      // the shared layers are served.
      const context = await this.memory.retrieve({
        task: `${stage.capability}:${stage.id}`,
        role: retrievalRoleFor(stage.to),
        ...(this.projectId === undefined ? {} : { projectId: this.projectId }),
      });
      const servedIds = [...context.items, ...context.negativeKnowledge].map((entry) => entry.item.id);
      return { context, servedIds };
    } catch {
      return undefined;
    }
  }

  /**
   * Rule 1 — the stage outcome enters memory as evidence, never as established knowledge, and the
   * review verdict feeds retrieval weighting: an accepted stage reinforces the knowledge it was
   * given, a rejected stage decays it. Advisory: never fails a stage.
   */
  private async recordLearning(
    stage: StageSpec,
    producerId: string,
    review: ReviewResult,
    servedIds: readonly string[],
  ): Promise<void> {
    if (this.memory === undefined) {
      return;
    }
    const verdict = review.accepted ? 'accepted' : 'rejected';
    const at = new Date().toISOString();
    try {
      await this.memory.observe({
        kind: review.accepted ? 'discovery' : 'failure',
        // A non-independent review is recorded as such: the outcome is evidence about the reviewer's
        // reach, and a review that could not vouch for the work must not read as a plain rejection.
        statement:
          `stage '${stage.id}' was ${verdict} by ${review.reviewerId} (score ${review.score.toFixed(3)})` +
          (review.independent ? '' : ' — same-family, not independent'),
        topic: stage.capability,
        scope: review.accepted ? 'project' : 'task',
        ...(this.projectId === undefined ? {} : { projectId: this.projectId }),
        provenance: {
          source: producerId,
          date: at,
          taskId: stage.id,
          verificationStatus: review.accepted ? 'reproduced' : 'unverified',
        },
        at,
      });
      // The exact knowledge that was served is fed back either way: on accept it is reinforced, on
      // reject it is decayed. Passing an empty set on rejection decayed nothing, so a stage that
      // failed review never learned which knowledge it had been given.
      await this.memory.feedback(servedIds, { success: review.accepted });
    } catch {
      // Memory is advisory; a failure here must not fail the run.
    }
  }
}

/** Maps a mesh agent id (`agent:backend`) to a retrieval profile. */
const RETRIEVAL_ROLE_BY_AGENT: Record<string, RetrievalRole> = {
  backend: 'coding',
  frontend: 'coding',
  database: 'coding',
  devops: 'coding',
  qa: 'testing',
  security: 'security',
  'red-team': 'security',
  research: 'research',
};

function retrievalRoleFor(agentId: string | undefined): RetrievalRole {
  if (agentId === undefined) {
    return 'default';
  }
  return RETRIEVAL_ROLE_BY_AGENT[agentId.replace(/^agent:/, '')] ?? 'default';
}

/** Attaches the retrieved context to an object payload; leaves anything else untouched. */
function withRetrievalContext(payload: unknown, context: RetrievalContext | undefined): unknown {
  if (context === undefined) {
    return payload;
  }
  if (context.items.length === 0 && context.negativeKnowledge.length === 0) {
    return payload;
  }
  const base =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : { payload };
  return { ...base, memory: context };
}

function extractScore(result: unknown): number | undefined {
  if (typeof result === 'object' && result !== null && 'score' in result) {
    const value: unknown = result.score;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
  }
  return undefined;
}
