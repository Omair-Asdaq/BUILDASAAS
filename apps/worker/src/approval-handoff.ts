import { randomUUID } from 'node:crypto';

import type { ApprovalOutcome, ApprovalRecord } from '@buildasaas/approvals';

/** How long a raised approval waits for an operator before it is escalated. */
export const DEFAULT_APPROVAL_TIMEOUT_MS = 15 * 60 * 1000;
/** How often a waiting stage re-reads its approval. */
export const APPROVAL_POLL_MS = 2_000;

/** The slice of `PostgresApprovalStore` the handoff writes and reads. */
export interface ApprovalRecords {
  getOrCreatePending(
    record: ApprovalRecord,
    audit: (created: ApprovalRecord) => { actor: string; type: string; payload: unknown },
  ): Promise<{ record: ApprovalRecord; created: boolean }>;
  get(id: string): Promise<ApprovalRecord | null>;
  decide(
    id: string,
    input: {
      outcome: ApprovalOutcome;
      actor: string;
      role: string | null;
      rationale: string;
    },
    audit?: (decided: ApprovalRecord) => { actor: string; type: string; payload: unknown },
  ): Promise<ApprovalRecord | null>;
}

/** Optional, best-effort notification after the approval and its audit event commit. */
export interface ApprovalNotifier {
  notify(type: string, payload: unknown): Promise<void>;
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
  notifier?: ApprovalNotifier;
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
 * closed by the system as `escalated` (never `approved`), so silence is not consent and the stale row
 * leaves the inbox. The durable row and every waiter observe the same outcome.
 */
export class DurableApprovalHandoff {
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private closed = false;

  constructor(private readonly options: DurableApprovalHandoffOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.pollMs = options.pollMs ?? APPROVAL_POLL_MS;
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ?? ((ms) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms)));
  }

  /**
   * Stops every wait. A graceful shutdown waits for active jobs, and a job waiting on an approval
   * would otherwise hold the shutdown for the whole approval window. An interrupted wait closes its
   * row as an audited system decision (so nothing is left pending that no one is waiting on) and
   * throws, which ends the stage without a verdict anyone made. A process that dies instead of
   * shutting down leaves its row pending, and the redelivered job resumes it (see `raise`).
   */
  close(): void {
    this.closed = true;
  }

  async raise(input: RaiseInput): Promise<RaisedApproval> {
    if (input.operations.length === 0) {
      // An approval that names nothing would authorize nothing, and must not be grantable.
      throw new Error('approval: a raised approval must name at least one operation');
    }
    const timeoutMs = input.timeoutMs ?? this.timeoutMs;
    // A redelivered job (a crash, a lost lock, a shutdown) asks the same question again: it resumes
    // the pending row already in the inbox instead of adding a duplicate that nothing would close.
    const proposal: ApprovalRecord = {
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
    const event = (record: ApprovalRecord) => ({
      actor: 'system:approvals',
      type: 'approval.raised',
      payload: {
        runId: input.runId,
        approvalId: record.id,
        gateKey: input.gateKey,
        operations: input.operations,
        ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      },
    });
    const { record: pending, created } = await this.options.records.getOrCreatePending(proposal, event);
    if (created && this.options.notifier !== undefined) {
      const raised = event(pending);
      try {
        await this.options.notifier.notify(raised.type, raised.payload);
      } catch (error) {
        // A notification is best effort; the durable approval and event already committed.
        console.error(`approval: notification failed (${error instanceof Error ? error.name : 'unknown error'})`);
      }
    }

    const deadline = pending.raisedAt + timeoutMs;
    for (;;) {
      if (this.closed) {
        await this.closeAs(
          pending.id,
          'denied',
          'system:worker-shutdown',
          'the worker shut down while waiting',
        );
        throw new Error('approval: the wait was interrupted because the worker is shutting down');
      }
      const current = await this.options.records.get(pending.id);
      if (current === null) {
        throw new Error('approval: pending record disappeared while waiting');
      }
      if (current.outcome !== null) {
        return { record: { ...current, outcome: current.outcome } };
      }
      if (this.now() >= deadline) {
        const timedOut = await this.closeAs(
          pending.id,
          'escalated',
          'system:approval-timeout',
          `no decision within ${String(timeoutMs)}ms; escalated`,
        );
        if (timedOut !== null) {
          if (timedOut.outcome !== 'escalated') throw new Error('approval: timeout did not record an escalation');
          return { record: { ...timedOut, outcome: 'escalated' } };
        }
        // An operator decision landed in the same instant: it wins, so re-read it.
        const settled = await this.options.records.get(pending.id);
        if (settled === null || settled.outcome === null) {
          throw new Error('approval: timeout lost its decision and no settled record is available');
        }
        return { record: { ...settled, outcome: settled.outcome } };
      }
      await this.sleep(this.pollMs);
    }
  }

  /**
   * Closes a pending row as a system denial or escalation, audited in the same transaction: a
   * system-closed approval is still a decision, and the console's live stream needs the event to drop
   * it from the inbox. `null` when an operator decided first.
   */
  private closeAs(id: string, outcome: 'denied' | 'escalated', actor: string, rationale: string): Promise<ApprovalRecord | null> {
    return this.options.records.decide(
      id,
      { outcome, actor, role: null, rationale },
      (decided) => ({
        actor,
        type: 'approval.decided',
        payload: {
          runId: decided.runId,
          approvalId: decided.id,
          outcome: decided.outcome,
          role: null,
        },
      }),
    );
  }
}
