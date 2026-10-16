import { randomUUID } from 'node:crypto';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

/** How long a raised approval waits for an operator before it is escalated. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 15 * 60 * 1000;
/** How often a waiting stage re-reads its approval. */
export const APPROVAL_POLL_MS = 2_000;

/** The slice of `PostgresApprovalStore` the handoff writes and reads. */
export interface ApprovalRecords {
  record(record: ApprovalRecord): Promise<void>;
  get(id: string): Promise<ApprovalRecord | null>;
  decide(
    id: string,
    input: {
      outcome: Exclude<ApprovalOutcome, 'escalated'>;
      actor: string;
      role: string | null;
      rationale: string;
    },
  ): Promise<ApprovalRecord | null>;
}

/** Where `approval.raised` is announced, so the console's live stream refreshes its inbox. */
export interface ApprovalAnnouncer {
  append(input: { actor: string; type: string; payload: unknown }): Promise<unknown>;
}

export interface RaiseInput {
  runId: string;
  stageId: string;
  gateKey: string;
  operations: string[];
  evidence?: string[];
  timeoutMs?: number;
}

export interface DurableApprovalHandoffOptions {
  records: ApprovalRecords;
  announce?: ApprovalAnnouncer;
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RaisedApproval {
  record: ApprovalRecord & { outcome: ApprovalOutcome };
}

/**
 * A human decision, made durable: raising writes a **pending** approval row — the one the operator's
 * console inbox lists and `POST /api/approvals/:id/decision` decides — then waits for that decision.
 *
 * Before this, every gate that needed a human was an in-memory gate nobody could see, so the inbox was
 * always empty and a blocked deployment could never be unblocked. A wait that outlives its timeout is
 * closed by the system as `denied` (never `approved`) and reported to the caller as `escalated`, so
 * silence is not consent and the stale row leaves the inbox.
 */
export class DurableApprovalHandoff {
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: DurableApprovalHandoffOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.pollMs = options.pollMs ?? APPROVAL_POLL_MS;
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ?? ((ms) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms)));
  }

  async raise(input: RaiseInput): Promise<RaisedApproval> {
    if (input.operations.length === 0) {
      // An approval that names nothing would authorize nothing, and must not be grantable.
      throw new Error('approval: a raised approval must name at least one operation');
    }
    const timeoutMs = input.timeoutMs ?? this.timeoutMs;
    const pending: ApprovalRecord = {
      id: randomUUID(),
      runId: input.runId,
      stageId: input.stageId,
      gateKey: input.gateKey,
      operations: [...input.operations],
      requiredRoles: [],
      raisedAt: this.now(),
      decidedAt: null,
      outcome: null,
      actor: null,
      role: null,
      rationale: null,
      latencyMs: null,
    };
    await this.options.records.record(pending);
    await this.options.announce?.append({
      actor: 'system:approvals',
      type: 'approval.raised',
      payload: {
        runId: input.runId,
        approvalId: pending.id,
        gateKey: input.gateKey,
        operations: input.operations,
        ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      },
    });

    const deadline = pending.raisedAt + timeoutMs;
    for (;;) {
      const current = await this.options.records.get(pending.id);
      if (current !== null && current.outcome !== null) {
        return { record: { ...current, outcome: current.outcome } };
      }
      if (this.now() >= deadline) {
        const closed = await this.options.records.decide(pending.id, {
          outcome: 'denied',
          actor: 'system:approval-timeout',
          role: null,
          rationale: `no decision within ${String(timeoutMs)}ms; escalated`,
        });
        if (closed !== null) {
          return { record: { ...closed, outcome: 'escalated' } };
        }
        // An operator decision landed in the same instant: it wins, so re-read it.
        const settled = (await this.options.records.get(pending.id)) ?? pending;
        return { record: { ...settled, outcome: settled.outcome ?? 'escalated' } };
      }
      await this.sleep(this.pollMs);
    }
  }
}
