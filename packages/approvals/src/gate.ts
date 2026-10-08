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

    const timeoutMs = input.timeoutMs ?? 300_000;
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
      this.pending.set(request.id, { request, resolve, timer });
    });
  }

  decide(id: string, input: DecideInput): ApprovalRecord {
    const pending = this.pending.get(id);
    if (pending === undefined) {
      throw new Error(`no pending approval '${id}'`);
    }

    const { requiredRoles } = pending.request;
    const resolved = this.options.resolveRoles?.(input.actor) ?? [];

    if (requiredRoles.length > 0) {
      if (this.options.resolveRoles === undefined) {
        throw new Error(
          'approval gate: a role resolver is required to decide a role-restricted gate',
        );
      }
      const matched = requiredRoles.find((role) => resolved.includes(role));
      if (matched === undefined) {
        throw new Error(`actor '${input.actor}' is not permitted to decide gate '${pending.request.gateKey}'`);
      }
      return this.settle(id, input.outcome, input.actor, matched, input.rationale);
    }

    return this.settle(id, input.outcome, input.actor, resolved[0] ?? null, input.rationale);
  }

  pendingRequests(): ApprovalRequest[] {
    return [...this.pending.values()].map((entry) => entry.request);
  }

  decisions(): readonly ApprovalRecord[] {
    return this.history;
  }

  stats(): ApprovalStats {
    const decided = this.history.filter((record) => record.decidedAt !== null);
    const overrides = decided.filter(
      (record) => record.outcome === 'denied' || record.outcome === 'edited',
    ).length;
    const totalLatency = decided.reduce((sum, record) => sum + (record.latencyMs ?? 0), 0);
    return {
      decided: decided.length,
      overrides,
      overrideRate: decided.length === 0 ? 0 : overrides / decided.length,
      averageLatencyMs: decided.length === 0 ? 0 : totalLatency / decided.length,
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
    pending.resolve({ request: pending.request, record });
    return record;
  }
}
