import type { ApprovalRecord } from '@buildasaas/approvals';
import type {
  AckOutcome,
  AlertRecord,
  CancelIntent,
  CancelRequestResult,
  ChainedEvent,
  ClaimEscalation,
  ClaimResolutionRecord,
  DecideApprovalInput,
  EffectKey,
  EscalateStalledClaimInput,
  KillSwitchRecord,
  ListAlertsFilter,
  ListRunsFilter,
  RequestCancelInput,
  ReservationHoldEntry,
  ReservationHoldFilter,
  ReservationSettlementInput,
  ResolveStalledRunInput,
  RunRecord,
  SetKillSwitchInput,
  StalledEffect,
  StalledRunResolution,
  UnfinishedRun,
} from '@buildasaas/memory';
import type { RunRequest } from '@buildasaas/runtime';
import { RunAlreadyExistsError } from '@buildasaas/orchestrator';

import type {
  ApiDeps,
  AuditEntry,
  AuditSink,
  CancelDesk,
  EscalatedClaim,
  EventReader,
  ResolvedStalledRun,
  ResolveStalledClaimInput,
  RunReader,
} from './ports.js';

/**
 * In-memory counterparts of the Postgres stores, with the same observable rules (newest-first runs,
 * one decision per approval, ack only an alert). Not `async`: the lint rule `require-await` rejects an
 * async method with no await, so each returns `Promise.resolve` explicitly.
 */
export class InMemoryControlPlane implements RunReader, EventReader, AuditSink, CancelDesk {
  readonly runRecords = new Map<string, RunRecord>();
  readonly started: RunRequest[] = [];
  readonly eventRows: ChainedEvent[] = [];
  readonly approvalRecords = new Map<string, ApprovalRecord>();
  readonly switches: KillSwitchRecord[] = [];
  readonly acks = new Map<number, { by: string; at: string }>();

  // RunReader
  list(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    const rows = [...this.runRecords.values()]
      .filter((run) => filter.status === undefined || run.status === filter.status)
      .filter((run) => filter.projectIds === undefined || (run.productId !== null && filter.projectIds.includes(run.productId)))
      .filter((run) => filter.before === undefined || run.requestedAt < filter.before)
      .sort((a, b) => (a.requestedAt < b.requestedAt ? 1 : a.requestedAt > b.requestedAt ? -1 : 0));
    return Promise.resolve(rows.slice(0, filter.limit ?? 50));
  }

  get(runId: string): Promise<RunRecord | null> {
    return Promise.resolve(this.runRecords.get(runId) ?? null);
  }

  listUnfinished(olderThanMs: number): Promise<UnfinishedRun[]> {
    const cutoff = Date.now() - olderThanMs;
    return Promise.resolve(
      [...this.runRecords.values()]
        .filter((run) => run.status === 'pending' || run.status === 'running')
        .filter((run) => Date.parse(run.requestedAt) < cutoff)
        .map((run) => ({
          runId: run.runId,
          status: run.status,
          requestedAt: run.requestedAt,
          startedAt: run.startedAt,
        })),
    );
  }

  /** A `RunStarter`: records the pending intent row, as `startRun` does, and remembers the request. */
  readonly startRun = (request: RunRequest): Promise<void> => {
    if (this.runRecords.has(request.runId)) {
      return Promise.reject(new RunAlreadyExistsError(request.runId));
    }
    this.started.push(request);
    this.runRecords.set(request.runId, {
      runId: request.runId,
      kind: request.kind,
      actor: request.actor,
      productId: request.productId ?? null,
      status: 'pending',
      attempt: null,
      reason: null,
      // Dated in the past (and still increasing) so the store's "older than" reads behave as they do
      // against Postgres, where a row's `requested_at` is already behind the query's `now()`.
      requestedAt: new Date(Date.now() - 1_000 + this.runRecords.size).toISOString(),
      startedAt: null,
      finishedAt: null,
      cancelRequestedAt: null,
    });
    return Promise.resolve();
  };

  // EventReader + AuditSink
  read(limit = 1000): Promise<ChainedEvent[]> {
    return Promise.resolve(this.eventRows.slice(-limit));
  }

  readByRun(runId: string, limit = 1000, projectIds?: readonly string[]): Promise<ChainedEvent[]> {
    const project = this.runRecords.get(runId)?.productId;
    if (projectIds !== undefined && (project === undefined || project === null || !projectIds.includes(project))) {
      return Promise.resolve([]);
    }
    return Promise.resolve(
      this.eventRows
        .filter((event) => (event.payload as { runId?: unknown } | null)?.runId === runId)
        .slice(0, limit),
    );
  }

  readByRunScoped(runId: string, projectIds: readonly string[], limit = 1000): Promise<ChainedEvent[]> {
    return this.readByRun(runId, limit, projectIds);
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
  listPending(limit = 200, projectIds?: readonly string[]): Promise<ApprovalRecord[]> {
    return Promise.resolve(
      [...this.approvalRecords.values()]
        .filter((record) => record.decidedAt === null)
        .filter((record) => {
          if (projectIds === undefined) return true;
          const project = this.runRecords.get(record.runId)?.productId;
          return project !== undefined && project !== null && projectIds.includes(project);
        })
        .sort((a, b) => a.raisedAt - b.raisedAt)
        .slice(0, limit),
    );
  }

  listByRun(runId: string, projectIds?: readonly string[]): Promise<ApprovalRecord[]> {
    const project = this.runRecords.get(runId)?.productId;
    if (projectIds !== undefined && (project === undefined || project === null || !projectIds.includes(project))) {
      return Promise.resolve([]);
    }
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
    projectIds?: readonly string[],
  ): Promise<ApprovalRecord | null> {
    const record = this.approvalRecords.get(id);
    if (record === undefined || record.decidedAt !== null) {
      return Promise.resolve(null);
    }
    const project = this.runRecords.get(record.runId)?.productId;
    if (projectIds !== undefined && (project === undefined || project === null || !projectIds.includes(project))) return null;
    const decidedAt = input.decidedAt ?? Date.now();
    const decided: ApprovalRecord = {
      ...record,
      decidedAt,
      outcome: input.outcome,
      actor: input.actor,
      role: input.role,
      rationale: input.rationale,
      latencyMs: Math.max(0, decidedAt - record.raisedAt),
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

  // RecoveryDesk
  /** Seeded by a test; the real store reads them from `stage_effect`. */
  readonly stalledEffects: StalledEffect[] = [];
  /** Keys confirmed applied: out of the stalled list, but their row still exists in the real ledger. */
  private readonly appliedClaims = new Set<string>();
  /** The append-only resolutions this fake recorded, newest last. */
  readonly claimResolutions: ClaimResolutionRecord[] = [];

  async resolveStalled(
    runId: string,
    input: ResolveStalledRunInput,
    audit?: (resolution: ResolvedStalledRun) => AuditEntry,
  ): Promise<StalledRunResolution> {
    const record = this.runRecords.get(runId);
    if (record === undefined) {
      return { outcome: 'missing' };
    }
    if (record.status !== 'pending' && record.status !== 'running') {
      return { outcome: 'already-terminal', status: record.status };
    }
    const stalledEffects = this.stalledEffects.filter((effect) => effect.runId === runId).length;
    this.runRecords.set(runId, {
      ...record,
      status: input.status,
      reason: input.reason,
      finishedAt: new Date().toISOString(),
    });
    if (audit !== undefined) {
      await this.append(audit({ ...input, runId, stalledEffects }));
    }
    return { outcome: 'resolved', runId, status: input.status, stalledEffects };
  }

  async escalateStalledClaim(
    key: EffectKey,
    input: EscalateStalledClaimInput,
    audit?: (escalation: EscalatedClaim) => AuditEntry,
  ): Promise<ClaimEscalation> {
    const claim = this.stalledEffects.find(
      (effect) =>
        effect.runId === key.runId &&
        effect.stageKey === key.stageKey &&
        effect.effectKey === key.effectKey,
    );
    if (claim === undefined) {
      return { outcome: 'missing' };
    }
    if (audit !== undefined) {
      await this.append(audit({ ...key, ...input, ownerToken: claim.ownerToken }));
    }
    return { outcome: 'escalated', ownerToken: claim.ownerToken };
  }

  /**
   * The in-memory form of `PostgresEffectLedger.resolveClaim`: `applied` records the completion,
   * `not-applied` removes the stalled claim (a re-arm), an applied claim is never removed, and every
   * accepted resolution is kept. Synchronous internally, so only the decision table is exercised here.
   */
  async resolveStalledClaim(
    key: EffectKey,
    input: ResolveStalledClaimInput,
    actor: string,
    audit?: (resolution: ClaimResolutionRecord) => AuditEntry[],
  ): Promise<ClaimResolutionRecord | null> {
    if (input.outcome !== 'applied' && input.outcome !== 'not-applied') {
      throw new Error(`claim resolution: unknown outcome '${String(input.outcome)}'`);
    }
    if (actor.trim() === '') {
      throw new Error('claim resolution: an actor is required');
    }
    if (input.evidence.reference.trim() === '') {
      throw new Error('claim resolution: evidence must name a reference');
    }

    const id = `${key.runId}\u0000${key.stageKey}\u0000${key.effectKey}`;
    const index = this.stalledEffects.findIndex(
      (effect) =>
        effect.runId === key.runId &&
        effect.stageKey === key.stageKey &&
        effect.effectKey === key.effectKey,
    );
    const appliedAlready = this.appliedClaims.has(id);
    if (index < 0 && !appliedAlready) {
      return null;
    }

    let result: ClaimResolutionRecord['result'];
    if (input.outcome === 'applied') {
      result = appliedAlready ? 'already-applied' : 'applied';
      this.appliedClaims.add(id);
      if (index >= 0) {
        this.stalledEffects.splice(index, 1);
      }
    } else if (appliedAlready) {
      // An applied claim is never removed, whatever was attested.
      result = 'already-applied';
    } else {
      this.stalledEffects.splice(index, 1);
      result = 'rearmed';
    }

    const record: ClaimResolutionRecord = {
      runId: key.runId,
      stageKey: key.stageKey,
      effectKey: key.effectKey,
      outcome: input.outcome,
      result,
      evidence: input.evidence,
      actor,
      at: new Date().toISOString(),
    };
    this.claimResolutions.push(record);
    if (audit !== undefined) {
      for (const entry of audit(record)) {
        await this.append(entry);
      }
    }
    return record;
  }

  // CancelDesk
  /** The intents recorded by this fake; the real store keeps them in the `run` row's columns. */
  readonly cancelIntents = new Map<string, CancelIntent>();

  async requestCancel(
    runId: string,
    input: RequestCancelInput,
    audit?: (intent: CancelIntent) => AuditEntry,
    projectIds?: readonly string[],
  ): Promise<CancelRequestResult> {
    if (input.actor.trim() === '') {
      throw new Error('cancel: an actor is required');
    }
    const record = this.runRecords.get(runId);
    if (record === undefined || (projectIds !== undefined && (record.productId === null || !projectIds.includes(record.productId)))) {
      return { outcome: 'missing' };
    }
    if (record.status !== 'pending' && record.status !== 'running') {
      return { outcome: 'already-terminal', status: record.status };
    }
    const held = this.cancelIntents.get(runId);
    if (held !== undefined) {
      return { outcome: 'already-requested', intent: held };
    }
    const intent: CancelIntent = {
      runId,
      requestedAt: new Date().toISOString(),
      by: input.actor,
      reason: input.reason === undefined || input.reason.trim() === '' ? null : input.reason.trim(),
    };
    this.cancelIntents.set(runId, intent);
    this.runRecords.set(runId, { ...record, cancelRequestedAt: intent.requestedAt });
    if (audit !== undefined) {
      await this.append(audit(intent));
    }
    return { outcome: 'requested', intent };
  }

  // ReservationAdmin
  /** Seeded by a test; the real store reads them from `model_reservation_hold`. */
  readonly reservationHolds = new Map<string, ReservationHoldEntry>();

  /** One open hold a test can settle or release, and can attribute to whatever it needs. */
  seedReservation(overrides: Partial<ReservationHoldEntry> = {}): ReservationHoldEntry {
    const id = overrides.id ?? `hold-${String(this.reservationHolds.size + 1)}`;
    const hold: ReservationHoldEntry = {
      id,
      route: 'openai|fixture/model',
      provider: 'openai',
      model: 'fixture/model',
      estimatedTokens: 100,
      estimatedUsd: 1,
      runId: null,
      stage: null,
      status: 'open',
      actualTokens: null,
      actualUsd: null,
      // Dated in the past and still increasing, so oldest-first reads match the seeding order.
      createdAt: new Date(Date.now() - 60_000 + this.reservationHolds.size).toISOString(),
      settledAt: null,
      ...overrides,
    };
    this.reservationHolds.set(id, hold);
    return hold;
  }

  listReservations(filter: ReservationHoldFilter = {}): Promise<ReservationHoldEntry[]> {
    const rows = [...this.reservationHolds.values()]
      .filter((hold) => filter.status === undefined || hold.status === filter.status)
      .sort(
        (left, right) =>
          left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id),
      );
    const offset = filter.offset ?? 0;
    return Promise.resolve(rows.slice(offset, offset + (filter.limit ?? 200)));
  }

  getReservation(id: string): Promise<ReservationHoldEntry | null> {
    return Promise.resolve(this.reservationHolds.get(id) ?? null);
  }

  settleReservation(id: string, actual: ReservationSettlementInput): Promise<boolean> {
    const hold = this.reservationHolds.get(id);
    if (hold === undefined || hold.status !== 'open') {
      return Promise.resolve(false);
    }
    this.reservationHolds.set(id, {
      ...hold,
      status: 'settled',
      actualTokens: actual.actualTokens,
      actualUsd: actual.actualUsd,
      settledAt: new Date().toISOString(),
    });
    return Promise.resolve(true);
  }

  releaseReservation(id: string): Promise<boolean> {
    const hold = this.reservationHolds.get(id);
    if (hold === undefined || hold.status !== 'open') {
      return Promise.resolve(false);
    }
    // A release states nothing about usage, so the actuals stay null.
    this.reservationHolds.set(id, {
      ...hold,
      status: 'released',
      settledAt: new Date().toISOString(),
    });
    return Promise.resolve(true);
  }

  /** The `ApiDeps` view of this fake. Methods whose names collide across ports are adapted here. */
  deps(): ApiDeps {
    return {
      runs: {
        list: (filter) => this.list(filter),
        get: (runId) => this.get(runId),
        listUnfinished: (olderThanMs) => this.listUnfinished(olderThanMs),
      },
      startRun: this.startRun,
      events: this,
      audit: this,
      approvals: {
        listPending: (limit, projectIds) => this.listPending(limit, projectIds),
        listByRun: (runId) => this.listByRun(runId),
        listByRunScoped: (runId, projectIds) => this.listByRun(runId, projectIds),
        listDecided: () => this.listDecided(),
        get: (id) => Promise.resolve(this.getApproval(id)),
        decide: (id, input, audit, projectIds) => this.decide(id, input, audit, projectIds),
      },
      killSwitch: {
        list: () => Promise.resolve([...this.switches]),
        set: (input, audit) => this.set(input, audit),
      },
      alerts: {
        list: (filter) => this.listAlerts(filter),
        ack: (seq, actor, audit) => this.ack(seq, actor, audit),
      },
      recovery: {
        listStalledEffects: (limit, runId, offset) =>
          Promise.resolve(
            this.stalledEffects
              .filter((effect) => runId === undefined || effect.runId === runId)
              .slice(offset ?? 0, (offset ?? 0) + (limit ?? 200)),
          ),
        resolveStalled: (runId, input, audit) => this.resolveStalled(runId, input, audit),
        escalateStalledClaim: (key, input, audit) => this.escalateStalledClaim(key, input, audit),
        resolveStalledClaim: (key, input, actor, audit) =>
          this.resolveStalledClaim(key, input, actor, audit),
      },
      cancel: {
        requestCancel: (runId, input, audit, projectIds) => this.requestCancel(runId, input, audit, projectIds),
      },
      reservations: {
        list: (filter) => this.listReservations(filter),
        get: (id) => this.getReservation(id),
        settleWithAudit: async (id, actual, audit) => {
          const hold = this.reservationHolds.get(id);
          if (hold === undefined || hold.status !== 'open') return null;
          const updated: ReservationHoldEntry = { ...hold, status: 'settled', ...actual, settledAt: new Date().toISOString() };
          await this.append(audit(updated));
          this.reservationHolds.set(id, updated);
          return updated;
        },
        releaseWithAudit: async (id, audit) => {
          const hold = this.reservationHolds.get(id);
          if (hold === undefined || hold.status !== 'open') return null;
          const updated: ReservationHoldEntry = { ...hold, status: 'released', settledAt: new Date().toISOString() };
          await this.append(audit(updated));
          this.reservationHolds.set(id, updated);
          return updated;
        },
      },
    };
  }
}
