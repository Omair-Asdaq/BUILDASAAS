import type { ApprovalRecord } from '@buildasaas/approvals';
import type {
  AckOutcome,
  AlertRecord,
  CancelIntent,
  CancelRequestResult,
  ChainedEvent,
  ClaimEscalation,
  ClaimResolutionEvidence,
  ClaimResolutionOutcome,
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

/**
 * What the API reads and writes, declared by the API. The Postgres stores in `@buildasaas/memory`
 * satisfy these structurally; `fakes.ts` holds the in-memory counterparts the tests use.
 */
export interface RunReader {
  list(filter?: ListRunsFilter): Promise<RunRecord[]>;
  get(runId: string): Promise<RunRecord | null>;
  /** Runs that never reached a terminal state, so abandoned work can be seen rather than inferred. */
  listUnfinished(olderThanMs: number): Promise<UnfinishedRun[]>;
}

/** Records the intent, then enqueues (`startRun`, ADR 0010). */
export type RunStarter = (request: RunRequest) => Promise<void>;

export interface EventReader {
  /** The most recent `limit` events, ascending — used to find the chain's tip. */
  read(limit?: number): Promise<ChainedEvent[]>;
  readByRun(runId: string, limit?: number): Promise<ChainedEvent[]>;
  readByRunScoped(runId: string, projectIds: readonly string[], limit?: number): Promise<ChainedEvent[]>;
  readSince(seq: number, limit?: number, type?: string): Promise<ChainedEvent[]>;
}

/** Operator actions are appended to the same hash-chained log the engine writes. */
export interface AuditSink {
  append(input: AuditEntry): Promise<unknown>;
}

/** One audit record. A mutating port takes a builder for it and writes it in the same transaction. */
export interface AuditEntry {
  actor: string;
  type: string;
  payload: unknown;
}

export interface ApprovalInbox {
  listPending(limit?: number, projectIds?: readonly string[]): Promise<ApprovalRecord[]>;
  listByRun(runId: string): Promise<ApprovalRecord[]>;
  listByRunScoped(runId: string, projectIds: readonly string[]): Promise<ApprovalRecord[]>;
  /** Decided approvals, most recent first. */
  listDecided(limit?: number): Promise<ApprovalRecord[]>;
  get(id: string): Promise<ApprovalRecord | null>;
  /** `audit` is written with the decision, atomically; it is not written when nothing was decided. */
  decide(
    id: string,
    input: DecideApprovalInput,
    audit: (decided: ApprovalRecord) => AuditEntry,
    projectIds?: readonly string[],
  ): Promise<ApprovalRecord | null>;
}

export interface KillSwitchControl {
  list(): Promise<KillSwitchRecord[]>;
  /** `audit` is written with the switch change, atomically. */
  set(
    input: SetKillSwitchInput,
    audit: (record: KillSwitchRecord) => AuditEntry,
  ): Promise<KillSwitchRecord>;
}

export interface AlertInbox {
  list(filter?: ListAlertsFilter): Promise<AlertRecord[]>;
  /** `audit` is written with the ack, atomically, only when this call acked the alert. */
  ack(seq: number, actor: string, audit: (outcome: AckOutcome) => AuditEntry): Promise<AckOutcome>;
}

/**
 * The operator's recovery desk. Stalled claims are listed and, on the operator's explicit evidence
 * that the work has stopped, a verdict or an escalation is recorded — never a re-application of an
 * effect and never a change of claim owner. The one exception is `resolveStalledClaim`: an explicit,
 * audited override of the claim's at-most-once rule, described where it is declared.
 */
export interface RecoveryDesk {
  listStalledEffects(limit?: number, runId?: string, offset?: number): Promise<StalledEffect[]>;
  /** `audit` is written with the verdict, atomically; it is not written when nothing changed. */
  resolveStalled(
    runId: string,
    input: ResolveStalledRunInput,
    audit: (resolution: ResolvedStalledRun) => AuditEntry,
  ): Promise<StalledRunResolution>;
  /** `audit` is written with the escalation, atomically; the claim row itself is left untouched. */
  escalateStalledClaim(
    key: EffectKey,
    input: EscalateStalledClaimInput,
    audit: (escalation: EscalatedClaim) => AuditEntry,
  ): Promise<ClaimEscalation>;
  /**
   * Resolves one stalled claim from the operator's attestation, and is the **only** path that may
   * remove an unapplied claim without an owner token. `applied` records the completion; `not-applied`
   * re-arms the effect by deleting the stalled claim. `null` means there is no such claim. The audit
   * entries are written with the mutation, in one transaction.
   */
  resolveStalledClaim(
    key: EffectKey,
    input: ResolveStalledClaimInput,
    actor: string,
    audit: (resolution: ClaimResolutionRecord) => AuditEntry[],
  ): Promise<ClaimResolutionRecord | null>;
}

/** What the operator states when resolving a claim: their conclusion, and where it came from. */
export interface ResolveStalledClaimInput {
  outcome: ClaimResolutionOutcome;
  evidence: ClaimResolutionEvidence;
}

/** What a recorded resolution contains, and therefore what the audit event names. */
export interface ResolvedStalledRun {
  runId: string;
  status: ResolveStalledRunInput['status'];
  reason: string;
  evidence: ResolveStalledRunInput['evidence'];
  stalledEffects: number;
}

export interface EscalatedClaim {
  runId: string;
  stageKey: string;
  effectKey: string;
  ownerToken: string | null;
  reason: string;
  evidence: EscalateStalledClaimInput['evidence'];
}

/**
 * The operator's cancellation desk. A request records a durable intent about a run that is still open;
 * it is never an outcome, never interrupts a stage already running, and never releases, completes or
 * re-owns a claim.
 */
export interface CancelDesk {
  /** `audit` is written with the intent, atomically; it is not written when nothing changed. */
  requestCancel(
    runId: string,
    input: RequestCancelInput,
    audit: (intent: CancelIntent) => AuditEntry,
    projectIds?: readonly string[],
  ): Promise<CancelRequestResult>;
}

/**
 * The operator's recovery of a durable reservation hold. A provider attempt that died with an unknown
 * outcome leaves its hold `open` on purpose, so its route's headroom stays reserved until a human says
 * what happened.
 *
 * `settle` and `release` are the store's own transitions: only a row that is still `open` moves, and a
 * row that already left `open` reports `false` rather than being rewritten. So this desk can close a
 * hold but can never re-open one, change a settled row's numbers, or touch any other row.
 *
 * It is a **reservation, not an invoice**: the actuals are the operator's attestation, not a provider
 * statement, and calling this is not reconciliation.
 */
export interface ReservationAdmin {
  list(filter?: ReservationHoldFilter): Promise<ReservationHoldEntry[]>;
  get(id: string): Promise<ReservationHoldEntry | null>;
  /** The hold transition and audit append commit together; null means no open hold matched. */
  settleWithAudit(id: string, actual: ReservationSettlementInput, audit: (hold: ReservationHoldEntry) => AuditEntry): Promise<ReservationHoldEntry | null>;
  releaseWithAudit(id: string, audit: (hold: ReservationHoldEntry) => AuditEntry): Promise<ReservationHoldEntry | null>;
}

export interface ApiDeps {
  runs: RunReader;
  startRun: RunStarter;
  events: EventReader;
  audit: AuditSink;
  approvals: ApprovalInbox;
  killSwitch: KillSwitchControl;
  alerts: AlertInbox;
  recovery: RecoveryDesk;
  cancel: CancelDesk;
  /** The reservation holds; absent leaves their routes answering `503` rather than a fake pass. */
  reservations?: ReservationAdmin;
  /** Liveness of what the API depends on; `false` turns `/api/health` into a 503. */
  ready?: () => Promise<boolean>;
}
