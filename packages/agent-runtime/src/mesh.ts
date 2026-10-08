import { randomUUID } from 'node:crypto';

import type { TrustLabel } from '@buildasaas/shared-types';

import { redTeam } from './adversarial.js';
import type { AgentCard, Artifact, MeshTask, TaskState } from './types.js';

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
  /** Required to substantiate any `trusted` dispatch. A trusted claim with no resolver is refused. */
  resolveProvenance?: ProvenanceResolver;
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

/** Best-effort text for scanning; a payload that will not serialize is stringified instead. */
function scanText(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  try {
    return JSON.stringify(payload) ?? '';
  } catch {
    return String(payload);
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
    private readonly options: AgentMeshOptions = {},
  ) {}

  register(worker: AgentWorker): void {
    const existing = this.workers.get(worker.card.id);
    if (existing !== undefined) {
      throw new Error(`mesh: agent '${worker.card.id}' is already registered`);
    }
    if (worker.card.role === 'orchestrator' && worker.card.id !== this.orchestratorId) {
      throw new Error(`mesh: exactly one orchestrator is allowed (got '${worker.card.id}')`);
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
   * Independent reviewers for a producer: adversarial roles (or roles they are allowed to
   * review), excluding the producer itself and the producer's model family.
   */
  reviewersFor(producerId: string): AgentCard[] {
    const producer = this.workers.get(producerId)?.card;
    if (producer === undefined) {
      return [];
    }
    return this.cards()
      .filter((card) => card.id !== producer.id)
      .filter((card) => card.modelFamily !== producer.modelFamily)
      .filter(
        (card) =>
          card.role === 'critic' ||
          card.role === 'red-team' ||
          card.reviewsRoles.includes(producer.role),
      );
  }

  tasks(): readonly MeshTask[] {
    return this.history;
  }

  task(id: string): MeshTask | undefined {
    return this.history.find((task) => task.id === id);
  }

  async dispatch<TResult = unknown>(input: DispatchInput): Promise<HandoffResult<TResult>> {
    if (input.from !== this.orchestratorId) {
      throw new Error(`mesh: only the orchestrator ('${this.orchestratorId}') may dispatch (got '${input.from}')`);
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
   * deployment recorded backs it; a claim that *cannot* be substantiated is refused outright rather
   * than silently downgraded, because a claim quietly rewritten is a claim nobody can debug, and a
   * missing resolver is a configuration failure rather than a fact about the input.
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
    const resolve = this.options.resolveProvenance;
    if (resolve === undefined) {
      const detail = 'a provenance resolver is required to substantiate a trusted dispatch';
      this.transition(task, 'rejected', detail);
      throw new Error(`mesh: refusing an unsubstantiated trusted dispatch — ${detail}`);
    }
    // The resolver answered: a provenance recorded untrusted, or one it has never seen, both read as
    // untrusted. That is a fact about the input, not a misconfiguration.
    return (await resolve(input.provenanceId)) === 'trusted' ? 'trusted' : 'untrusted';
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
