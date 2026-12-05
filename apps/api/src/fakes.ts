import type { ApprovalRecord } from '@buildasaas/approvals';
import type { Deployment } from '@buildasaas/contracts';
import type {
  AckOutcome,
  AlertRecord,
  ChainedEvent,
  DecideApprovalInput,
  KillSwitchRecord,
  KnowledgeItem,
  ListAlertsFilter,
  ListRunsFilter,
  RunRecord,
  SetKillSwitchInput,
} from '@buildasaas/memory';
import type { RunRequest } from '@buildasaas/runtime';

import type { ApiDeps, AuditEntry, AuditSink, EventReader, RunReader } from './ports.js';

/**
 * In-memory counterparts of the Postgres stores, with the same observable rules (newest-first runs,
 * one decision per approval, ack only an alert). Not `async`: the lint rule `require-await` rejects an
 * async method with no await, so each returns `Promise.resolve` explicitly.
 */
export class InMemoryControlPlane implements RunReader, EventReader, AuditSink {
  readonly runRecords = new Map<string, RunRecord>();
  readonly started: RunRequest[] = [];
  readonly eventRows: ChainedEvent[] = [];
  readonly approvalRecords = new Map<string, ApprovalRecord>();
  readonly switches: KillSwitchRecord[] = [];
  readonly acks = new Map<number, { by: string; at: string }>();
  readonly knowledgeItems: KnowledgeItem[] = [];
  readonly deploymentRecords = new Map<string, Deployment>();
  /** Which project each fake deployment serves, so `latestServing` can answer without trusting state. */
  readonly servingPorts = new Map<string, { port: number; deploymentId: string }>();

  // RunReader
  list(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    const rows = [...this.runRecords.values()]
      .filter((run) => filter.status === undefined || run.status === filter.status)
      .filter((run) => filter.before === undefined || run.requestedAt < filter.before)
      .sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : a.requestedAt > b.requestedAt ? -1 : 0));
    return Promise.resolve(rows.slice(0, filter.limit ?? 50));
  }

  get(runId: string): Promise<RunRecord | null> {
    return Promise.resolve(this.runRecords.get(runId) ?? null);
  }

  /** A `RunStarter`: records the pending intent row, as `startRun` does, and remembers the request. */
  readonly startRun = (request: RunRequest): Promise<void> => {
    this.started.push(request);
    if (!this.runRecords.has(request.runId)) {
      this.runRecords.set(request.runId, {
        runId: request.runId,
        kind: request.kind,
        actor: request.actor,
        productId: request.productId ?? null,
        status: 'pending',
        attempt: null,
        reason: null,
        requestedAt: new Date(Date.now() + this.runRecords.size).toISOString(),
        startedAt: null,
        finishedAt: null,
      });
    }
    return Promise.resolve();
  };

  // EventReader + AuditSink
  read(limit = 1000): Promise<ChainedEvent[]> {
    return Promise.resolve(this.eventRows.slice(-limit));
  }

  readByRun(runId: string, limit = 1000): Promise<ChainedEvent[]> {
    return Promise.resolve(
      this.eventRows
        .filter((event) => (event.payload as { runId?: unknown } | null)?.runId === runId)
        .slice(0, limit),
    );
  }

  readSince(seq: number, limit = 200, type?: string): Promise<ChainedEvent[]> {
    return Promise.resolve(
      this.eventRows
        .filter((event) => event.seq > seq && (type === undefined || event.type === type))
        .slice(0, limit),
    );
  }

  append(input: { actor: string; type: string; payload: unknown }): Promise<ChainedEvent> {
    const event: ChainedEvent = {
      seq: this.eventRows.length + 1,
      actor: input.actor,
      type: input.type,
      payload: input.payload,
      prevHash: 'fake',
      hash: 'fake',
      at: new Date().toISOString(),
    };
    this.eventRows.push(event);
    return Promise.resolve(event);
  }

  // ApprovalInbox
  listPending(): Promise<ApprovalRecord[]> {
    return Promise.resolve(
      [...this.approvalRecords.values()].filter((record) => record.decidedAt === null),
    );
  }

  listByRun(runId: string): Promise<ApprovalRecord[]> {
    return Promise.resolve(
      [...this.approvalRecords.values()].filter((record) => record.runId === runId),
    );
  }

  listDecided(): Promise<ApprovalRecord[]> {
    return Promise.resolve(
      [...this.approvalRecords.values()].filter((record) => record.decidedAt !== null),
    );
  }

  getApproval(id: string): ApprovalRecord | null {
    return this.approvalRecords.get(id) ?? null;
  }

  async decide(
    id: string,
    input: DecideApprovalInput,
    audit?: (decided: ApprovalRecord) => AuditEntry,
  ): Promise<ApprovalRecord | null> {
    const record = this.approvalRecords.get(id);
    if (record === undefined || record.decidedAt !== null) {
      return Promise.resolve(null);
    }
    const decidedAt = input.decidedAt ?? Date.now();
    const decided: ApprovalRecord = {
      ...record,
      decidedAt,
      outcome: input.outcome,
      actor: input.actor,
      role: input.role,
      rationale: input.rationale,
      latencyMs: Math.max(0, decidedAt - record.raisedAt),
      ...(input.feedback === undefined ? {} : { feedback: input.feedback }),
      ...(input.planText === undefined ? {} : { planText: input.planText }),
    };
    this.approvalRecords.set(id, decided);
    if (audit !== undefined) {
      await this.append(audit(decided));
    }
    return decided;
  }

  // KillSwitchControl
  async set(
    input: SetKillSwitchInput,
    audit?: (record: KillSwitchRecord) => AuditEntry,
  ): Promise<KillSwitchRecord> {
    const index = this.switches.findIndex(
      (s) => s.scope === input.scope && s.scopeRef === input.scopeRef,
    );
    if (index >= 0) {
      this.switches.splice(index, 1);
    }
    const record: KillSwitchRecord = {
      id: `ks-${this.switches.length + 1}`,
      ...input,
      at: new Date().toISOString(),
    };
    this.switches.unshift(record);
    if (audit !== undefined) {
      await this.append(audit(record));
    }
    return record;
  }

  // AlertInbox
  listAlerts(filter: ListAlertsFilter = {}): Promise<AlertRecord[]> {
    const alerts = this.eventRows
      .filter((event) => event.type === 'alert.raised')
      .filter((event) => filter.unackedOnly !== true || !this.acks.has(event.seq))
      .map((event) => {
        const ack = this.acks.get(event.seq);
        return {
          seq: event.seq,
          at: event.at,
          alert: event.payload,
          ackedBy: ack?.by ?? null,
          ackedAt: ack?.at ?? null,
        };
      })
      .reverse();
    return Promise.resolve(alerts.slice(0, filter.limit ?? 100));
  }

  async ack(
    seq: number,
    actor: string,
    audit?: (outcome: AckOutcome) => AuditEntry,
  ): Promise<AckOutcome> {
    if (!this.eventRows.some((event) => event.seq === seq && event.type === 'alert.raised')) {
      return 'not-found';
    }
    if (this.acks.has(seq)) {
      return 'already-acked';
    }
    this.acks.set(seq, { by: actor, at: new Date().toISOString() });
    if (audit !== undefined) {
      await this.append(audit('acked'));
    }
    return 'acked';
  }

  /** The `ApiDeps` view of this fake. Methods whose names collide across ports are adapted here. */
  deps(): ApiDeps {
    return {
      runs: { list: (filter) => this.list(filter), get: (runId) => this.get(runId) },
      startRun: this.startRun,
      events: this,
      audit: this,
      approvals: {
        listPending: () => this.listPending(),
        listByRun: (runId) => this.listByRun(runId),
        listDecided: () => this.listDecided(),
        get: (id) => Promise.resolve(this.getApproval(id)),
        decide: (id, input, audit) => this.decide(id, input, audit),
      },
      killSwitch: {
        list: () => Promise.resolve([...this.switches]),
        set: (input, audit) => this.set(input, audit),
      },
      alerts: {
        list: (filter) => this.listAlerts(filter),
        ack: (seq, actor, audit) => this.ack(seq, actor, audit),
      },
      deployments: {
        listByRun: (runId) =>
          Promise.resolve(
            [...this.deploymentRecords.values()]
              .filter((record) => record.runId === runId)
              .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
          ),
        listByProject: (projectId) =>
          Promise.resolve(
            [...this.deploymentRecords.values()]
              .filter((record) => record.target.projectId === projectId)
              .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
          ),
        get: (deploymentId) => Promise.resolve(this.deploymentRecords.get(deploymentId) ?? null),
      },
      products: {
        locate: (projectId) => Promise.resolve(this.servingPorts.get(projectId) ?? null),
      },
      // The store's scope rule: shared layers always, project layers only for the asked-for project.
      knowledge: {
        scopedItems: (projectId) =>
          Promise.resolve(
            this.knowledgeItems.filter(
              (item) =>
                item.layer === 'global' ||
                item.layer === 'external' ||
                (projectId !== undefined && item.projectId === projectId),
            ),
          ),
      },
      // Spend is summed from the `model.usage` events this fake already holds, so the Projects list is
      // exercised against the same records every other assertion sees.
      runUsage: {
        costs: (runIds) => {
          const want = new Set(runIds);
          const totals = new Map<string, number | null>();
          for (const event of this.eventRows) {
            if (event.type !== 'model.usage') {
              continue;
            }
            const payload = (event.payload ?? {}) as { runId?: unknown; costUsd?: unknown };
            if (typeof payload.runId !== 'string' || !want.has(payload.runId)) {
              continue;
            }
            const current = totals.get(payload.runId);
            if (typeof payload.costUsd === 'number' && Number.isFinite(payload.costUsd)) {
              totals.set(payload.runId, (current ?? 0) + payload.costUsd);
            } else {
              totals.set(payload.runId, current ?? null);
            }
          }
          return Promise.resolve(totals);
        },
      },
    };
  }
}
