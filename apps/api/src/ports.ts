import type { ApprovalRecord } from '@buildasaas/approvals';
import type { Settings, SystemHealth } from '@buildasaas/contracts';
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

/**
 * What the API reads and writes, declared by the API. The Postgres stores in `@buildasaas/memory`
 * satisfy these structurally; `fakes.ts` holds the in-memory counterparts the tests use.
 */
export interface RunReader {
  list(filter?: ListRunsFilter): Promise<RunRecord[]>;
  get(runId: string): Promise<RunRecord | null>;
}

/** Records the intent, then enqueues (`startRun`, ADR 0010). */
export type RunStarter = (request: RunRequest) => Promise<void>;

export interface EventReader {
  /** The most recent `limit` events, ascending — used to find the chain's tip. */
  read(limit?: number): Promise<ChainedEvent[]>;
  readByRun(runId: string, limit?: number): Promise<ChainedEvent[]>;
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
  listPending(limit?: number): Promise<ApprovalRecord[]>;
  listByRun(runId: string): Promise<ApprovalRecord[]>;
  /** Decided approvals, most recent first. */
  listDecided(limit?: number): Promise<ApprovalRecord[]>;
  get(id: string): Promise<ApprovalRecord | null>;
  /** `audit` is written with the decision, atomically; it is not written when nothing was decided. */
  decide(
    id: string,
    input: DecideApprovalInput,
    audit: (decided: ApprovalRecord) => AuditEntry,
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

/** The knowledge the API reads for analysis: the shared layers, plus one project's own (R62). */
export interface KnowledgeReader {
  scopedItems(projectId?: string): Promise<KnowledgeItem[]>;
}

/**
 * Queue depth, when the API has a queue to ask. Absent from `ApiDeps` means the deployment runs no
 * queue, which the health answer reports as `null` rather than as an idle queue.
 */
export interface QueueReader {
  counts(): Promise<{ waiting: number; active: number; failed: number }>;
}

/**
 * Model spend per run, for the Projects list. A single answer for many runs rather than one query per
 * run: `null` for a run means no `model.usage` event was recorded, which is not a cost of zero.
 */
export interface RunUsageReader {
  costs(runIds: readonly string[]): Promise<Map<string, number | null>>;
}

export interface ApiDeps {
  runs: RunReader;
  startRun: RunStarter;
  events: EventReader;
  audit: AuditSink;
  approvals: ApprovalInbox;
  killSwitch: KillSwitchControl;
  alerts: AlertInbox;
  knowledge: KnowledgeReader;
  /** Liveness of what the API depends on; `false` turns `/api/health` into a 503. */
  ready?: () => Promise<boolean>;
  /** Queue depth for the System Health page; absent when this API has no queue configured. */
  queue?: QueueReader;
  /** Model spend per run for the Projects list; absent means the list reports cost as unknown. */
  runUsage?: RunUsageReader;
  /** The effective model/sandbox configuration the Settings page shows, already secret-free. */
  settings?: () => Promise<SettingsView>;
  /** Registers that a build of the console exists, so System Health can say so without a file read. */
  consoleBuilt?: () => boolean;
  /** The worker subsystems this deployment registers, as named by the operator's environment. */
  subsystems?: () => string[];
}

/**
 * What `GET /api/settings` returns. Typed by the contract so the wire shape and this port cannot drift;
 * every field is a non-secret value chosen by the API's own assembler.
 */
export type SettingsView = Settings;
export type SystemHealthView = SystemHealth;
