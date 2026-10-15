import { randomUUID } from 'node:crypto';

import type {
  ApprovalOutcome,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalResult,
  ApprovalStats,
  DecideInput,
  RaiseApprovalInput,
  RoleResolver,
} from './types.js';

export interface ApprovalGateOptions {
  /**
   * Resolves the roles an actor holds. Required for any role-restricted gate; the role is never
   * read from the request (that would let a caller declare its own authority).
   */
  resolveRoles?: RoleResolver;
}

/** Five minutes: long enough for a human to look, short enough that a stalled gate escalates. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 300_000;

/**
 * How many decided records the in-memory history keeps. This history is a mirror for inspection, not
 * the durable record; unbounded, it is a leak in a long-lived process. Running tallies in `stats()`
 * stay exact regardless of the cap.
 */
const MAX_HISTORY = 10_000;

/**
 * The one rule for who may decide an approval, shared by the in-memory gate and any durable decision
 * channel, so the two cannot drift. Returns the role the decision is recorded under (`null` for an
 * unrestricted gate decided by an actor with no resolvable role); throws when the actor is not
 * permitted. The role always comes from the resolver, never from the caller.
 */
export function authorizeDecision(
  gate: { gateKey: string; requiredRoles: readonly string[] },
  actor: string,
  resolveRoles: RoleResolver | undefined,
): string | null {
  const resolved = resolveRoles?.(actor) ?? [];
  if (gate.requiredRoles.length === 0) {
    return resolved[0] ?? null;
  }
  if (resolveRoles === undefined) {
    throw new Error('approval gate: a role resolver is required to decide a role-restricted gate');
  }
  const matched = gate.requiredRoles.find((role) => resolved.includes(role));
  if (matched === undefined) {
    throw new Error(`actor '${actor}' is not permitted to decide gate '${gate.gateKey}'`);
  }
  return matched;
}

interface Pending {
  request: ApprovalRequest;
  resolve: (result: ApprovalResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Human approval gate (`docs/POLICY-AND-GOVERNANCE.md` §3). `raise` blocks until a human
 * decides or the durable timeout escalates. Decisions are role-restricted and recorded with
 * actor + rationale.
 */
export class ApprovalGate {
  private readonly pending = new Map<string, Pending>();
  private readonly history: ApprovalRecord[] = [];
  private decidedCount = 0;
  private overrides = 0;
  private totalLatencyMs = 0;

  constructor(
    private readonly clock: () => number = () => Date.now(),
    private readonly options: ApprovalGateOptions = {},
  ) {}

  raise(input: RaiseApprovalInput): Promise<ApprovalResult> {
    if (input.operations.length === 0) {
      return Promise.reject(
        new Error('approval requires explicit operations (Lies-in-the-Loop-safe rendering)'),
      );
    }

    const timeoutMs = input.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    const request: ApprovalRequest = {
      id: randomUUID(),
      runId: input.runId,
      stageId: input.stageId,
      gateKey: input.gateKey,
      operations: input.operations,
      requiredRoles: input.requiredRoles ?? [],
      artifacts: input.artifacts ?? {},
      evidence: input.evidence ?? [],
      dissent: input.dissent ?? [],
      raisedAt: this.clock(),
      timeoutMs,
    };

    return new Promise<ApprovalResult>((resolve) => {
      const timer = setTimeout(() => {
        this.settle(request.id, 'escalated', null, null, 'timed out; escalated to a human');
      }, timeoutMs);
      // Do not let a pending gate pin the process open: the timer is a fallback, not the reason the
      // process is alive.
      timer.unref?.();
      this.pending.set(request.id, { request, resolve, timer });
    });
  }

  decide(id: string, input: DecideInput): ApprovalRecord {
    const pending = this.pending.get(id);
    if (pending === undefined) {
      throw new Error(`no pending approval '${id}'`);
    }

    const role = authorizeDecision(pending.request, input.actor, this.options.resolveRoles);
    return this.settle(id, input.outcome, input.actor, role, input.rationale);
  }

  pendingRequests(): ApprovalRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  decisions(): readonly ApprovalRecord[] {
    // A copy: handing out the internal array lets a caller mutate the gate's history.
    return [...this.history];
  }

  stats(): ApprovalStats {
    return {
      decided: this.decidedCount,
      overrides: this.overrides,
      overrideRate: this.decidedCount === 0 ? 0 : this.overrides / this.decidedCount,
      averageLatencyMs: this.decidedCount === 0 ? 0 : this.totalLatencyMs / this.decidedCount,
    };
  }

  private settle(
    id: string,
    outcome: ApprovalOutcome,
    actor: string | null,
    role: string | null,
    rationale: string,
  ): ApprovalRecord {
    const pending = this.pending.get(id);
    if (pending === undefined) {
      throw new Error(`no pending approval '${id}'`);
    }
    clearTimeout(pending.timer);
    this.pending.delete(id);

    const decidedAt = this.clock();
    const record: ApprovalRecord = {
      id,
      runId: pending.request.runId,
      stageId: pending.request.stageId,
      gateKey: pending.request.gateKey,
      operations: pending.request.operations,
      requiredRoles: pending.request.requiredRoles,
      raisedAt: pending.request.raisedAt,
      decidedAt,
      outcome,
      actor,
      role,
      rationale,
      latencyMs: decidedAt - pending.request.raisedAt,
    };
    this.history.push(record);
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    }
    this.decidedCount += 1;
    if (record.outcome === 'denied' || record.outcome === 'edited') {
      this.overrides += 1;
    }
    this.totalLatencyMs += record.latencyMs ?? 0;
    pending.resolve({ request: pending.request, record });
    return record;
  }
}
