import type { AlertSeverity } from '@buildasaas/observability';
import type { AuthorizeRequest } from '@buildasaas/policy';
import type { Authorizer, EventSink } from '@buildasaas/runtime';

/**
 * The bounded remediation loop (R26/R40): the reader the alerts never had.
 *
 * Alerts have been raised since Phase 0.7 — `RunExecutor.raiseAlerts` evaluates the rules at the end
 * of a run, `DeploymentService` raises one for a failed or unverified deployment, and `apps/worker`'s
 * `eventLogAlertSink` records each as an `alert.raised` event. Nothing consumed them, so "nobody
 * notices" was still true in practice. This is the consumer: Detect -> Diagnose -> Decide -> Act ->
 * Verify, over the existing workflow path (a scheduled job), with every step recorded as an event.
 *
 * What it deliberately is not:
 * - **No model is consulted.** "Diagnose, rules first" is honoured by there being no second opinion
 *   to prefer: the diagnosis is a deterministic rule table, so a model can never be asked before the
 *   rules, and a live `LIVE_MODEL` switch has no bearing on this loop.
 * - **Not a general-purpose act-anywhere agent.** It can perform exactly the actions it is given a
 *   port for (`RemediationActions`), and a missing port is a recommendation, never an improvisation.
 * - **Deny-by-default.** The loop authorizes its own action (`remediate`) through the policy engine,
 *   which is empty by default — so with no `POLICY_ALLOWED_ACTIONS` the loop *recommends only*.
 *
 * The durable state is the event log itself: what has been attempted, what has been handled, and what
 * has recently failed are all derived by reading it. That keeps a redelivered job idempotent without a
 * new table, and it means the loop's own history is auditable with the same chain as everything else.
 */

/** The durable form an alert takes (`apps/worker`'s `eventLogAlertSink`). */
export const ALERT_RAISED = 'alert.raised';
/** One action was attempted for an alert, before it was known whether it worked. */
export const REMEDIATION_ATTEMPTED = 'remediation.attempted';
/** The loop finished with an alert. Its presence is what stops a redelivered job acting twice. */
export const REMEDIATION_HANDLED = 'remediation.handled';
/** The loop refused to act at all — a kill switch, or its own circuit breaker. */
export const REMEDIATION_STOPPED = 'remediation.stopped';
/**
 * A repair the loop handed off `unresolved` has since settled: its run ended, and this is how. Written by
 * {@link settleRepairs}, read by the breaker in place of the `unresolved` it settles.
 */
export const REMEDIATION_SETTLED = 'remediation.settled';

/**
 * The action the loop asks policy to authorize — deliberately **not** `deploy`/`rollback`.
 *
 * Those are live-system actions, and policy refuses one whose input is not substantiated trust. The
 * loop's input is a monitoring signal, not third-party content, so authorizing the rollback *here*
 * would either be refused by construction or would have to claim a trust it cannot substantiate.
 * The live-system rules are not bypassed, they are applied where they belong: the rollback itself
 * goes back through `DeploymentService.rollback`, which authorizes it as `rollback` with the
 * deployment's own substantiated provenance and requires the same approval. That is a **contract on
 * the rollback port**, and it is enforced rather than assumed: a rollback port must declare
 * `liveSystemAuthorized` (see `RollbackAction`) or the loop refuses the rollback. This action only
 * answers "may the loop attempt a remediation at all", and with the default (empty) allowlist it may
 * not.
 */
export const REMEDIATION_ACTION = 'remediate';

/** How many times one alert may be acted on before the loop gives up on it. */
export const DEFAULT_MAX_ATTEMPTS = 3;
/** Consecutive failed remediations that trip the loop's own circuit breaker. */
export const DEFAULT_BREAKER_THRESHOLD = 3;
/** How far back those failures are counted; a quiet window re-closes the breaker by itself. */
export const DEFAULT_BREAKER_WINDOW_MS = 60 * 60 * 1000;
/**
 * Actions applied but never verified (`unresolved`) within the breaker window that also open the
 * breaker. `unresolved` is not a failure, so it does not count toward the consecutive-failure
 * threshold — but a loop that only ever produces `unresolved` (a repair path with no verifier) must
 * still be bounded in total, or every new alert starts another build forever.
 */
export const DEFAULT_MAX_UNVERIFIED_PER_WINDOW = 5;
/** How many recent log events the loop scans. Bounds a job's cost on a long-lived log. */
export const DEFAULT_SCAN_WINDOW = 1_000;

/** A fired alert as it was recorded. `seq` is the log position, and the loop's identity for it. */
export interface RaisedAlert {
  seq: number;
  rule: string;
  /**
   * Carried for audit and read back from the log, but deliberately **not** used to gate action: the
   * loop treats every severity alike, because "is this alert worth remediating" is a diagnosis
   * question (answered by `rule`), not a severity one.
   */
  severity: AlertSeverity;
  message: string;
  /** Present when the alert could be tied to a run; absent otherwise. */
  runId?: string;
  at: string;
}

/** One log line, in the shape this loop needs. `PostgresEventLog.read` satisfies it structurally. */
export interface RemediationLogEntry {
  seq: number;
  type: string;
  payload: unknown;
  at: string;
}

/** Append plus a bounded read. `PostgresEventLog` (via `EventSink` + `read`) satisfies it. */
export interface RemediationLogPort extends EventSink {
  read(limit?: number): Promise<readonly RemediationLogEntry[]>;
}

export type RemediationAction = 'rollback' | 'repair-task' | 'recommend';

export interface Diagnosis {
  cause: string;
  action: RemediationAction;
  rationale: string;
}

/** A deterministic rule: the whole diagnosis, in order. First match wins. */
export interface DiagnosisRule {
  when(alert: RaisedAlert): boolean;
  action: RemediationAction;
  cause: string;
  rationale: string;
}

/**
 * The rule table. A deployment that did not verify (or whose outcome is unknown) is a release that
 * should be returned to the last known-good one; a stage that finished in error is work to redo.
 * Anything else is unknown to this loop, and an unknown cause is a recommendation, never an action.
 */
export const DIAGNOSIS_RULES: readonly DiagnosisRule[] = [
  {
    when: (alert) => alert.rule === 'deployment.outcome',
    action: 'rollback',
    cause: 'a release did not verify, failed, or left an unknown outcome',
    rationale:
      'the deployment subsystem raises this only for a release that is not confirmed running, and the last known-good release is the state to return to',
  },
  {
    when: (alert) => alert.rule === 'span.error',
    action: 'repair-task',
    cause: 'a stage span finished in error',
    rationale:
      'a failed stage is work to redo through the agent path, which is bounded and sandboxed; it changes nothing outside the build',
  },
];

/** The diagnosis for an alert: the first matching rule, or an explicit "unknown". */
export function diagnose(alert: RaisedAlert): Diagnosis {
  for (const rule of DIAGNOSIS_RULES) {
    if (rule.when(alert)) {
      return { cause: rule.cause, action: rule.action, rationale: rule.rationale };
    }
  }
  return {
    cause: 'no diagnosis rule matched',
    action: 'recommend',
    rationale: 'an unrecognised alert becomes a recommendation: this loop does not improvise',
  };
}

/** What an action port reports back. `refused` is a decision, not a failure. */
export interface ActionOutcome {
  status: 'applied' | 'refused' | 'failed' | 'unresolved';
  detail: string;
  /** A deployment id or a run id, when the action produced one. */
  reference?: string;
  /** The project the action concerned, when it is known. Scopes the knowledge it records. */
  projectId?: string;
}

export interface ActionInput {
  alert: RaisedAlert;
  actor: string;
  /** Which attempt this is, counting from 1 — so an action id can be deterministic per attempt. */
  attempt: number;
}

/**
 * **The rollback port contract.** A rollback is a live-system action, so the trust guard that refuses
 * a live-system action derived from unsubstantiated input must apply to it. The loop cannot apply that
 * guard itself — its own authorization is `remediate` (a `write` action), and it holds no provenance to
 * substantiate a `rollback` — so the responsibility belongs to the port, and the loop enforces that the
 * port accepts it: a port must set `liveSystemAuthorized: true` to declare that it re-authorizes the
 * rollback as a live-system action (the wired port goes back through `DeploymentService.rollback`,
 * which authorizes `rollback` with the deployment's own substantiated provenance and its approval
 * rule). A port that does not set the flag is refused, so an unguarded live-system action cannot be
 * performed through this loop.
 */
export type RollbackAction = ((input: ActionInput) => Promise<ActionOutcome>) & {
  /** Set only by a port that re-authorizes the rollback as a live-system action before performing it. */
  readonly liveSystemAuthorized?: boolean;
};

/**
 * The actions the loop may perform. Each is a port: absent means the loop recommends and stops, so a
 * deployment that wires no rollback cannot have one performed on its behalf.
 *
 * Declared as function-valued properties rather than methods: the loop looks the action up by name and
 * calls it detached from the object, and a detached *method* is exactly the `this`-scoping hazard the
 * lint rule rejects.
 */
export interface RemediationActions {
  rollback?: RollbackAction;
  /** A Phase 3 repair task: a new agent-path run, bounded and sandboxed. */
  repair?: (input: ActionInput) => Promise<ActionOutcome>;
}

export interface Verification {
  outcome: 'verified' | 'failed' | 'unknown';
  detail: string;
}

/** Confirms an applied remediation actually took effect. Absent, an applied action is `unresolved`. */
export type RemediationVerifier = (input: {
  alert: RaisedAlert;
  outcome: ActionOutcome;
  /** Which action was applied, so a verifier for one is not asked about the other. */
  action: RemediationAction;
}) => Promise<Verification>;

/**
 * The approval seam. `DeploymentService`'s rule — an approval is read from the approval system's own
 * records, never asserted by the caller — is why this is a function over stored records rather than a
 * boolean on the input. Evaluation supplies a scripted approver; production reads `approval` rows.
 */
export type RemediationApprovalChecker = (input: {
  runId: string;
  operations: readonly string[];
}) => Promise<{ approved: boolean; by: string | null }>;

/** Structural: `PostgresKillSwitchStore.isEnabled` satisfies it. */
export interface KillSwitchReader {
  isEnabled(scope: 'global' | 'product' | 'agent', scopeRef: string | null): Promise<boolean>;
}

export type RemediationOutcome =
  'remediated' | 'recommended' | 'blocked' | 'failed' | 'unresolved' | 'exhausted' | 'stopped';

/** What the loop records as knowledge. The worker adapts it onto `MemoryGovernor.observe`. */
export interface RemediationKnowledgeEntry {
  /** `failure` records negative knowledge (Rule 8: never retried blindly); `discovery` what worked. */
  kind: 'failure' | 'discovery';
  statement: string;
  topic: string;
  scope: 'project' | 'environment' | 'workload';
  projectId: string | null;
  /** Where this came from, so the row answers "why do we believe this?" on its own. */
  source: string;
  action: RemediationAction;
  outcome: RemediationOutcome;
  attempts: number;
  at: string;
  confidence?: number;
  /** The deployment id or run id the action produced, when it produced one. */
  reference?: string;
  failure?: {
    problem: string;
    attempt: string;
    result: string;
    rootCause: string;
    conditions: string;
    alternativeThatWorked: string | null;
  };
}

export interface RemediationKnowledgeSink {
  record(entry: RemediationKnowledgeEntry): Promise<void>;
}

export interface RemediationDeps {
  /** Detect + audit. The event log is the loop's durable state. */
  log: RemediationLogPort;
  /** Decide. Deny-by-default, so an empty allowlist recommends only. */
  policy: Authorizer;
  /** The principal the loop acts as. Recorded on every decision and event. */
  actor?: string;
  /** Required for a rollback to proceed; absent, every rollback is `blocked`. */
  approvals?: RemediationApprovalChecker;
  /** The actions themselves. A missing port turns the action into a recommendation. */
  actions?: RemediationActions;
  /** Confirms an applied action took effect. Absent, `applied` is reported `unresolved`. */
  verify?: RemediationVerifier;
  /** A kill switch stops the loop, before any diagnosis is acted on. */
  killSwitches?: KillSwitchReader;
  /** The product this pass concerns, so a product-scoped kill switch is honoured. */
  productId?: string;
  /** Where the outcome is recorded. Absent, the outcome is only in the event log. */
  knowledge?: RemediationKnowledgeSink;
  maxAttempts?: number;
  breakerThreshold?: number;
  breakerWindowMs?: number;
  /** See {@link DEFAULT_MAX_UNVERIFIED_PER_WINDOW}. */
  maxUnverifiedPerWindow?: number;
  /** How many recent log events to scan. */
  scanWindow?: number;
  now?: () => string;
}

export interface RemediationResult {
  alertSeq: number;
  rule: string;
  action: RemediationAction;
  outcome: RemediationOutcome;
  detail: string;
  /** How many times this alert has been acted on, including this run's attempt. */
  attempts: number;
  reference?: string;
}

export interface RemediationReport {
  detected: number;
  /** Alerts the loop reached a verdict on in this run (idempotent: a handled one is not one). */
  handled: number;
  results: RemediationResult[];
  /** True when the loop's own breaker was open, so it acted on nothing. */
  breakerOpen: boolean;
}

const ALERT_SEQUENCE_KEY = 'alertSeq';

function isSeverity(value: unknown): value is AlertSeverity {
  return value === 'warning' || value === 'critical';
}

/**
 * Reads an `alert.raised` payload back into a {@link RaisedAlert}, or `null` when it is not one.
 *
 * The payload is `unknown` — it was written by another subsystem and may have been written by an
 * older version — so every field is checked rather than cast. A malformed alert is skipped, not
 * guessed at: an alert nobody can read is not evidence of anything the loop may act on.
 */
function toRaisedAlert(entry: RemediationLogEntry): RaisedAlert | null {
  if (entry.type !== ALERT_RAISED) {
    return null;
  }
  const payload = entry.payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const rule = record.rule;
  const message = record.message;
  if (typeof rule !== 'string' || rule === '' || typeof message !== 'string') {
    return null;
  }
  if (!isSeverity(record.severity)) {
    return null;
  }
  const runId = typeof record.runId === 'string' ? record.runId : undefined;
  return {
    seq: entry.seq,
    rule,
    severity: record.severity,
    message,
    ...(runId === undefined ? {} : { runId }),
    at: entry.at,
  };
}

/** The `alertSeq` a remediation event refers to, when it names one. */
function alertSeqOf(entry: RemediationLogEntry): number | null {
  const payload = entry.payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as Record<string, unknown>)[ALERT_SEQUENCE_KEY];
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/** The repair a handled or settled event is about, as one key: the alert and the run. */
function repairKey(entry: RemediationLogEntry): string | null {
  const payload = entry.payload as Record<string, unknown> | null;
  const seq = alertSeqOf(entry);
  const reference = payload?.reference;
  return seq === null || typeof reference !== 'string' ? null : `${String(seq)}:${reference}`;
}

/** The repairs that have settled, by {@link repairKey}. */
function settledRepairs(entries: readonly RemediationLogEntry[]): Set<string> {
  return new Set(
    entries
      .filter((entry) => entry.type === REMEDIATION_SETTLED)
      .map(repairKey)
      .filter((key): key is string => key !== null),
  );
}

/**
 * The outcome an entry gives the breaker: a handled event's verdict, or a settled repair's — so a repair
 * that later failed counts as a failure, and one that worked resets the count.
 */
function breakerOutcome(entry: RemediationLogEntry): string | null {
  return entry.type === REMEDIATION_SETTLED ? payloadOutcome(entry) : handledOutcome(entry);
}

function payloadOutcome(entry: RemediationLogEntry): string | null {
  const payload = entry.payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as Record<string, unknown>).outcome;
  return typeof value === 'string' ? value : null;
}

/** The outcome a `remediation.handled` event recorded, when it recorded one. */
function handledOutcome(entry: RemediationLogEntry): string | null {
  if (entry.type !== REMEDIATION_HANDLED) {
    return null;
  }
  const payload = entry.payload;
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const value = (payload as Record<string, unknown>).outcome;
  return typeof value === 'string' ? value : null;
}

/**
 * The loop's circuit breaker: how many remediations have failed **consecutively**, within the recent
 * window. A success resets it; a quiet window re-closes it, so a tripped breaker cannot strand the
 * loop forever — it stops automated action, it does not require a human to unwedge it.
 */
function consecutiveFailures(
  entries: readonly RemediationLogEntry[],
  nowMs: number,
  windowMs: number,
): number {
  let failures = 0;
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    if (Number.isNaN(at) || nowMs - at > windowMs) {
      continue;
    }
    const outcome = breakerOutcome(entry);
    if (outcome === null) {
      continue;
    }
    if (outcome === 'remediated') {
      failures = 0;
    } else if (outcome === 'failed') {
      // Only a confirmed negative counts. `unresolved` is *not* counted: it is either "the outcome
      // could not be established" or "no verifier is wired", and neither is evidence that remediation
      // is failing — treating it as a failure would let a verifier-less deployment trip the breaker
      // (unknown != failed). The consequence is deliberate: a loop that only ever produces `unresolved`
      // never trips its breaker, because it has not actually failed at anything.
      failures += 1;
    }
  }
  return failures;
}

/** How many remediations in the window ended `unresolved` — applied (or attempted) but unverified. */
function unverifiedInWindow(
  entries: readonly RemediationLogEntry[],
  nowMs: number,
  windowMs: number,
): number {
  // A repair that has since settled is no longer unverified: its verdict counts instead.
  const settled = settledRepairs(entries);
  let count = 0;
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    const key = repairKey(entry);
    if (
      !Number.isNaN(at) &&
      nowMs - at <= windowMs &&
      handledOutcome(entry) === 'unresolved' &&
      (key === null || !settled.has(key))
    ) {
      count += 1;
    }
  }
  return count;
}

/** The verdict of an attempt: `applied` is not success until the environment confirms it. */
function classify(outcome: ActionOutcome, verification: Verification | null): RemediationOutcome {
  if (outcome.status === 'refused') {
    return 'recommended';
  }
  if (outcome.status === 'failed') {
    return 'failed';
  }
  if (outcome.status === 'unresolved') {
    return 'unresolved';
  }
  // Applied. "Unverified is not verified": without a verifier, or with one that cannot tell, the
  // honest verdict is `unresolved` — never `remediated`.
  if (verification === null || verification.outcome === 'unknown') {
    return 'unresolved';
  }
  return verification.outcome === 'verified' ? 'remediated' : 'failed';
}

function summarize(outcome: ActionOutcome, verification: Verification | null): string {
  const verified =
    verification === null ? 'not verified' : `${verification.outcome}: ${verification.detail}`;
  return `${outcome.status} (${outcome.detail}); ${verified}`;
}

/**
 * One pass of the loop. It is safe to run repeatedly and concurrently-safe only when the caller
 * serializes it (the scheduled job takes an advisory lock): an alert already finished with is not
 * acted on again, and an alert that is still pending is resumed.
 */
export async function runRemediation(deps: RemediationDeps): Promise<RemediationReport> {
  const actor = deps.actor ?? 'system:remediation';
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const threshold = deps.breakerThreshold ?? DEFAULT_BREAKER_THRESHOLD;
  const windowMs = deps.breakerWindowMs ?? DEFAULT_BREAKER_WINDOW_MS;
  const scanWindow = deps.scanWindow ?? DEFAULT_SCAN_WINDOW;
  const maxUnverified = deps.maxUnverifiedPerWindow ?? DEFAULT_MAX_UNVERIFIED_PER_WINDOW;
  const nowRaw = deps.now?.() ?? new Date().toISOString();
  const nowMs = Date.parse(nowRaw);
  if (Number.isNaN(nowMs)) {
    // An unparseable `now()` would make every downstream `new Date(nowMs)` throw a RangeError and take
    // the whole batch down with a stack trace that names none of this. Fail with a message that does.
    throw new Error(`remediation: now() returned an unparseable timestamp '${nowRaw}'`);
  }
  const at = new Date(nowMs).toISOString();

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(
      `remediation: maxAttempts must be a positive integer (got ${String(maxAttempts)})`,
    );
  }
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new Error(
      `remediation: breakerThreshold must be a positive integer (got ${String(threshold)})`,
    );
  }
  if (!Number.isInteger(windowMs) || windowMs < 1) {
    throw new Error(
      `remediation: breakerWindowMs must be a positive integer (got ${String(windowMs)})`,
    );
  }
  if (!Number.isInteger(maxUnverified) || maxUnverified < 1) {
    throw new Error(
      `remediation: maxUnverifiedPerWindow must be a positive integer (got ${String(maxUnverified)})`,
    );
  }
  if (!Number.isInteger(scanWindow) || scanWindow < 1) {
    // A 0 (or negative) scanWindow would read nothing and silently no-op the whole loop.
    throw new Error(
      `remediation: scanWindow must be a positive integer (got ${String(scanWindow)})`,
    );
  }

  const entries = await deps.log.read(scanWindow);

  const detected = entries
    .map(toRaisedAlert)
    .filter((alert): alert is RaisedAlert => alert !== null);
  const handled = new Set(
    entries
      .filter((entry) => entry.type === REMEDIATION_HANDLED)
      .map(alertSeqOf)
      .filter(isNumber),
  );
  const attempted = new Map<number, number>();
  for (const entry of entries) {
    if (entry.type !== REMEDIATION_ATTEMPTED) {
      continue;
    }
    const seq = alertSeqOf(entry);
    if (seq !== null) {
      attempted.set(seq, (attempted.get(seq) ?? 0) + 1);
    }
  }

  const pending = detected.filter((alert) => !handled.has(alert.seq));

  // Alerts whose latest remediation record is already a kill-switch stop. While the switch stays on,
  // re-recording the stop every tick would grow the append-only log without bound and push the
  // pending alerts out of the scan window — so a stop is recorded once per alert per switch period.
  const lastRecord = new Map<number, RemediationLogEntry>();
  for (const entry of entries) {
    if (
      entry.type === REMEDIATION_STOPPED ||
      entry.type === REMEDIATION_ATTEMPTED ||
      entry.type === REMEDIATION_HANDLED
    ) {
      const seq = alertSeqOf(entry);
      if (seq !== null) {
        lastRecord.set(seq, entry);
      }
    }
  }
  const stopRecorded = new Set(
    [...lastRecord].filter(([, entry]) => entry.type === REMEDIATION_STOPPED).map(([seq]) => seq),
  );

  // The breaker is checked before anything else is attempted, and it is the whole loop's breaker:
  // once it is open the loop acts on nothing, so a broken remediation cannot be re-run every tick.
  const failedRun = consecutiveFailures(entries, nowMs, windowMs) >= threshold;
  const unverified = unverifiedInWindow(entries, nowMs, windowMs);
  const breakerOpen = failedRun || unverified >= maxUnverified;
  if (breakerOpen) {
    if (pending.length > 0) {
      await deps.log.append({
        actor,
        type: REMEDIATION_STOPPED,
        payload: {
          reason: 'circuit breaker open',
          threshold,
          windowMs,
          pending: pending.length,
          detail: failedRun
            ? `${String(threshold)} consecutive remediations failed within ${String(windowMs)}ms`
            : `${String(unverified)} remediations were applied without verification within ${String(windowMs)}ms (bound ${String(maxUnverified)})`,
        },
        at,
      });
    }
    return { detected: detected.length, handled: 0, results: [], breakerOpen: true };
  }

  const results: RemediationResult[] = [];
  for (const alert of pending) {
    try {
      // One alert failing must not take down the batch: `remediateOne` already guards its ports, and
      // this outer guard turns any remaining throw into an `unresolved` verdict for that alert alone.
      results.push(
        await remediateOne({
          deps,
          actor,
          alert,
          at,
          attempts: attempted.get(alert.seq) ?? 0,
          maxAttempts,
          stopAlreadyRecorded: stopRecorded.has(alert.seq),
        }),
      );
    } catch (error) {
      results.push({
        alertSeq: alert.seq,
        rule: alert.rule,
        action: diagnose(alert).action,
        outcome: 'unresolved',
        detail: `the remediation loop could not complete for this alert: ${describe(error)}`,
        attempts: attempted.get(alert.seq) ?? 0,
      });
    }
  }

  // `stopped` results are not durably handled (they leave no handled marker, by design), so they are
  // not counted here: `handled` counts alerts the loop *finished with*, not alerts it merely saw.
  const durablyHandled = results.filter((result) => result.outcome !== 'stopped').length;
  return { detected: detected.length, handled: durablyHandled, results, breakerOpen: false };
}

interface OneInput {
  deps: RemediationDeps;
  actor: string;
  alert: RaisedAlert;
  at: string;
  attempts: number;
  maxAttempts: number;
  /** The latest record for this alert is already a kill-switch stop, so it is not written again. */
  stopAlreadyRecorded: boolean;
}

async function remediateOne(input: OneInput): Promise<RemediationResult> {
  const { deps, actor, alert, at, attempts, maxAttempts, stopAlreadyRecorded } = input;
  const diagnosis = diagnose(alert);

  const finish = async (
    outcome: RemediationOutcome,
    detail: string,
    extra: { reference?: string; projectId?: string; attempts?: number } = {},
  ): Promise<RemediationResult> => {
    const reference = extra.reference;
    await deps.log.append({
      actor,
      type: REMEDIATION_HANDLED,
      payload: {
        [ALERT_SEQUENCE_KEY]: alert.seq,
        rule: alert.rule,
        action: diagnosis.action,
        outcome,
        detail,
        attempts: extra.attempts ?? attempts,
        ...(reference === undefined ? {} : { reference }),
      },
      at,
    });
    try {
      await recordKnowledge(deps, {
        alert,
        diagnosis,
        outcome,
        detail,
        at,
        attempts: extra.attempts ?? attempts,
        ...(reference === undefined ? {} : { reference }),
        ...(extra.projectId === undefined ? {} : { projectId: extra.projectId }),
      });
    } catch {
      // A knowledge sink that fails must not change the verdict already written to the event log, nor
      // abort the batch: the outcome is durable in the log, and the knowledge is a secondary record.
    }
    return {
      alertSeq: alert.seq,
      rule: alert.rule,
      action: diagnosis.action,
      outcome,
      detail,
      attempts: extra.attempts ?? attempts,
      ...(reference === undefined ? {} : { reference }),
    };
  };

  // A stop is **not** a handling. Writing `REMEDIATION_HANDLED` here would mark the alert finished and
  // permanently consume it — a kill switch would swallow every pending alert instead of letting the
  // loop resume them when the switch is lifted. So a stop emits `REMEDIATION_STOPPED` (the event the
  // kill switch is documented to produce) and nothing else, mirroring the breaker path, which also
  // leaves pending alerts resumable.
  const stop = async (detail: string): Promise<RemediationResult> => {
    if (stopAlreadyRecorded) {
      return {
        alertSeq: alert.seq,
        rule: alert.rule,
        action: diagnosis.action,
        outcome: 'stopped',
        detail,
        attempts,
      };
    }
    await deps.log.append({
      actor,
      type: REMEDIATION_STOPPED,
      payload: {
        [ALERT_SEQUENCE_KEY]: alert.seq,
        rule: alert.rule,
        action: diagnosis.action,
        reason: 'kill switch',
        detail,
      },
      at,
    });
    return {
      alertSeq: alert.seq,
      rule: alert.rule,
      action: diagnosis.action,
      outcome: 'stopped',
      detail,
      attempts,
    };
  };

  // 1. Kill switch. It stops the loop before the diagnosis is acted on — a switch that only stopped
  //    *some* actions would be a switch nobody could rely on.
  if (await killSwitchOn(deps, actor)) {
    return stop('a kill switch is enabled, so the loop acted on nothing');
  }

  // 2. Diagnose (rules first, and only rules — see the module comment).
  if (diagnosis.action === 'recommend') {
    return finish('recommended', `${diagnosis.cause}: ${diagnosis.rationale}`);
  }

  // 3. Bounded attempts: one alert is not retried forever.
  if (attempts >= maxAttempts) {
    return finish(
      'exhausted',
      `already attempted ${String(attempts)} time(s), the bound is ${String(maxAttempts)}`,
    );
  }

  // 4. Decide: may the loop attempt a remediation at all? Deny-by-default, so an unset allowlist
  //    lands here and the loop recommends rather than acting.
  const resource = alert.runId === undefined ? `alert:${String(alert.seq)}` : `run:${alert.runId}`;
  const request: AuthorizeRequest = {
    actor,
    action: REMEDIATION_ACTION,
    resource,
    context: { agent: actor },
  };
  const decision = deps.policy.authorize(request);
  if (decision.result !== 'allow') {
    return finish('recommended', `policy ${decision.result}: ${decision.reason}`);
  }

  // 5a. No port, no action — decided before the approval and the port contract, so a deployment that
  //     wires no rollback gets a recommendation, not a misleading 'blocked'.
  const action = diagnosis.action === 'rollback' ? deps.actions?.rollback : deps.actions?.repair;
  if (action === undefined) {
    return finish(
      'recommended',
      `no '${diagnosis.action}' action is wired, so nothing was attempted`,
    );
  }

  // 5. A rollback needs an approval, read from the approval system's records. A repair task does
  //    not: it builds in the sandbox and changes nothing that is running.
  if (diagnosis.action === 'rollback') {
    const runId = alert.runId;
    const checker = deps.approvals;
    if (runId === undefined || checker === undefined) {
      return finish(
        'blocked',
        'a rollback requires an approval and none can be resolved for this alert (no run or no approval store)',
      );
    }
    const approval = await checker({
      runId,
      operations: [`rollback ${resource} for alert ${alert.rule}`],
    });
    if (!approval.approved) {
      return finish(
        'blocked',
        'a rollback requires an approval and none is recorded for this alert',
      );
    }
  }

  // 5b. A rollback is a live-system action, so the port must re-authorize it as one. The loop enforces
  //     the port contract here: a rollback port that does not declare `liveSystemAuthorized` is refused,
  //     so no unguarded live-system action is performed through this loop (see `RollbackAction`).
  if (diagnosis.action === 'rollback' && deps.actions?.rollback?.liveSystemAuthorized !== true) {
    return finish(
      'blocked',
      'the rollback port does not declare it re-authorizes the rollback as a live-system action, so the rollback was not performed',
    );
  }

  // 6. Act, through the port the deployment wired.

  const attemptNumber = attempts + 1;
  await deps.log.append({
    actor,
    type: REMEDIATION_ATTEMPTED,
    payload: {
      [ALERT_SEQUENCE_KEY]: alert.seq,
      rule: alert.rule,
      action: diagnosis.action,
      attempt: attemptNumber,
    },
    at,
  });

  let outcome: ActionOutcome;
  try {
    outcome = await action({ alert, actor, attempt: attemptNumber });
  } catch (error) {
    // The port threw. Whether it applied anything is unknown, so the honest verdict is `unresolved`,
    // never `failed`: a throwing port is not evidence that the effect did not happen.
    outcome = {
      status: 'unresolved',
      detail: `the '${diagnosis.action}' port threw: ${describe(error)}`,
    };
  }

  // 7. Verify. An applied action that nobody can confirm is `unresolved`, never `remediated`; a
  //    verifier that throws leaves the same `unresolved`, not a pass and not a failure.
  let verification: Verification | null = null;
  if (outcome.status === 'applied' && deps.verify !== undefined) {
    try {
      verification = await deps.verify({ alert, outcome, action: diagnosis.action });
    } catch (error) {
      verification = { outcome: 'unknown', detail: `the verifier threw: ${describe(error)}` };
    }
  }
  const verdict = classify(outcome, verification);
  const detail = summarize(outcome, verification);
  return finish(verdict, detail, {
    attempts: attemptNumber,
    ...(outcome.reference === undefined ? {} : { reference: outcome.reference }),
    ...(outcome.projectId === undefined ? {} : { projectId: outcome.projectId }),
  });
}

async function killSwitchOn(deps: RemediationDeps, actor: string): Promise<boolean> {
  const switches = deps.killSwitches;
  if (switches === undefined) {
    return false;
  }
  try {
    if (await switches.isEnabled('global', null)) {
      return true;
    }
    // A product-scoped switch applies when this pass names a product; without one there is nothing to
    // match it against, so it is simply not consulted.
    if (deps.productId !== undefined && (await switches.isEnabled('product', deps.productId))) {
      return true;
    }
    return await switches.isEnabled('agent', actor);
  } catch {
    // A kill-switch store that cannot answer has not said "go": the safe direction is to stop.
    return true;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

/** Rule 8: a failed remediation is recorded so it is never retried blindly. */
async function recordKnowledge(
  deps: RemediationDeps,
  input: {
    alert: RaisedAlert;
    diagnosis: Diagnosis;
    outcome: RemediationOutcome;
    detail: string;
    at: string;
    attempts: number;
    reference?: string;
    projectId?: string;
  },
): Promise<void> {
  const sink = deps.knowledge;
  if (sink === undefined) {
    return;
  }
  const { alert, diagnosis, outcome } = input;
  const source = `remediation:${alert.rule}#${String(alert.seq)}`;
  const action = diagnosis.action;
  // With no project the item is scoped to the environment, which is the honest narrower claim.
  const scope: 'project' | 'environment' =
    input.projectId === undefined ? 'environment' : 'project';
  const base = {
    topic: 'operations.remediation',
    scope,
    projectId: input.projectId ?? null,
    source,
    action,
    outcome,
    attempts: input.attempts,
    at: input.at,
  };

  if (outcome === 'remediated') {
    await sink.record({
      ...base,
      kind: 'discovery',
      statement: `remediating '${alert.rule}' with ${action} worked: ${input.detail}`,
      confidence: 0.5,
      ...(input.reference === undefined ? {} : { reference: input.reference }),
    });
    return;
  }

  if (outcome === 'failed') {
    await sink.record({
      ...base,
      kind: 'failure',
      statement: `remediating '${alert.rule}' with ${action} did not succeed: ${input.detail}`,
      failure: {
        problem: `${alert.rule}: ${alert.message}`,
        attempt: `${action}${input.reference === undefined ? '' : ` (${input.reference})`}`,
        result: input.detail,
        rootCause: diagnosis.cause,
        conditions: `after ${String(input.attempts)} attempt(s) on alert #${String(alert.seq)}`,
        alternativeThatWorked: null,
      },
    });
    return;
  }

  // `unresolved`, `recommended`, `blocked`, `exhausted` and `stopped` are not failures — the first
  // because the outcome is genuinely unknown, the rest because no effect was attempted. Recording
  // any of them as a failure would assert something the loop cannot support.
  await sink.record({
    ...base,
    kind: 'discovery',
    statement:
      outcome === 'unresolved'
        ? `remediating '${alert.rule}' with ${action} could not be established: ${input.detail}`
        : `remediation of '${alert.rule}' was ${outcome}: ${input.detail}`,
    confidence: outcome === 'unresolved' ? 0.3 : 0.4,
  });
}

function isNumber(value: number | null): value is number {
  return value !== null;
}

/** What the run store says of a run: its status, or `null` when it has no record of it. */
export interface RepairRunReader {
  statusOf(runId: string): Promise<string | null>;
}

export interface SettleRepairsDeps {
  log: RemediationLogPort;
  runs: RepairRunReader;
  /** Where a settled repair becomes knowledge; absent, it is only in the event log. */
  knowledge?: RemediationKnowledgeSink;
  actor?: string;
  /** An ISO-8601 clock, as the loop's own. */
  now?: () => string;
  /** How many recent log events are scanned; see {@link DEFAULT_SCAN_WINDOW}. */
  scanWindow?: number;
}

export interface SettledRepair {
  alertSeq: number;
  rule: string;
  reference: string;
  outcome: 'remediated' | 'failed';
  detail: string;
}

export interface SettleRepairsReport {
  settled: SettledRepair[];
  /** Repair runs that have not ended yet; a later sweep settles them. */
  pending: number;
}

/**
 * The loop's other half for a repair task (B4). The loop queues a repair run and, since the run has not
 * finished when it asks, hands it off `unresolved`. This sweep comes back: for each such repair whose run
 * has ended, it records how — `remediated` when the run succeeded (its checks passed and an independent
 * review accepted it), `failed` when it failed or could not converge — and records that as knowledge, a
 * discovery or a failure, unverified, for the memory governor to promote only once it is validated.
 *
 * What a settled `remediated` claims is exactly that: the repair passed its own checks and review. It does
 * not claim the alert's condition has cleared in a running system; nothing here deploys the repair.
 * Idempotent: a repair is settled once, and a redelivered sweep finds it settled.
 */
export async function settleRepairs(deps: SettleRepairsDeps): Promise<SettleRepairsReport> {
  const actor = deps.actor ?? 'system:remediation';
  const at = deps.now?.() ?? new Date().toISOString();
  const entries = await deps.log.read(deps.scanWindow ?? DEFAULT_SCAN_WINDOW);
  const settled = settledRepairs(entries);
  const report: SettleRepairsReport = { settled: [], pending: 0 };
  for (const entry of entries) {
    const payload = entry.payload as Record<string, unknown> | null;
    const key = repairKey(entry);
    const alertSeq = alertSeqOf(entry);
    if (
      handledOutcome(entry) !== 'unresolved' ||
      payload?.action !== 'repair-task' ||
      key === null ||
      alertSeq === null ||
      settled.has(key)
    ) {
      continue;
    }
    const reference = String(payload.reference);
    const rule = typeof payload.rule === 'string' ? payload.rule : 'unknown';
    const status = await deps.runs.statusOf(reference);
    if (status !== 'succeeded' && status !== 'failed' && status !== 'unresolved') {
      report.pending += 1;
      continue;
    }
    const outcome: 'remediated' | 'failed' = status === 'succeeded' ? 'remediated' : 'failed';
    const detail =
      status === 'succeeded'
        ? `repair run '${reference}' succeeded: its checks passed and an independent review accepted it`
        : `repair run '${reference}' ended ${status}: no repair passed its checks and review`;
    await deps.log.append({
      actor,
      type: REMEDIATION_SETTLED,
      payload: { [ALERT_SEQUENCE_KEY]: alertSeq, rule, reference, outcome, detail },
      at,
    });
    settled.add(key);
    report.settled.push({ alertSeq, rule, reference, outcome, detail });
    const sink = deps.knowledge;
    if (sink === undefined) {
      continue;
    }
    const base = {
      topic: 'operations.remediation',
      scope: 'environment' as const,
      projectId: null,
      source: `remediation:${rule}#${String(alertSeq)}`,
      action: 'repair-task' as const,
      outcome,
      attempts: typeof payload.attempts === 'number' ? payload.attempts : 1,
      at,
      reference,
    };
    try {
      await sink.record(
        outcome === 'remediated'
          ? {
              ...base,
              kind: 'discovery',
              statement: `repairing '${rule}' with a repair task worked: ${detail}`,
              confidence: 0.5,
            }
          : {
              ...base,
              kind: 'failure',
              statement: `repairing '${rule}' with a repair task did not succeed: ${detail}`,
              failure: {
                problem: rule,
                attempt: `repair task (${reference})`,
                result: detail,
                rootCause: 'the repair run did not converge on a change that passed its checks and review',
                conditions: `alert #${String(alertSeq)}`,
                alternativeThatWorked: null,
              },
            },
      );
    } catch {
      // Knowledge is advisory: the settled event is the record.
    }
  }
  return report;
}
