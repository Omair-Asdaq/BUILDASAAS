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
 * The action the loop asks policy to authorize — deliberately **not** `deploy`/`rollback`.
 *
 * Those are live-system actions, and policy refuses one whose input is not substantiated trust. The
 * loop's input is a monitoring signal, not third-party content, so authorizing the rollback *here*
 * would either be refused by construction or would have to claim a trust it cannot substantiate.
 * The live-system rules are not bypassed, they are applied where they belong: the rollback itself
 * goes back through `DeploymentService.rollback`, which authorizes it as `rollback` with the
 * deployment's own substantiated provenance and requires the same approval. This action only answers
 * "may the loop attempt a remediation at all", and with the default (empty) allowlist it may not.
 */
export const REMEDIATION_ACTION = 'remediate';

/** How many times one alert may be acted on before the loop gives up on it. */
export const DEFAULT_MAX_ATTEMPTS = 3;
/** Consecutive failed remediations that trip the loop's own circuit breaker. */
export const DEFAULT_BREAKER_THRESHOLD = 3;
/** How far back those failures are counted; a quiet window re-closes the breaker by itself. */
export const DEFAULT_BREAKER_WINDOW_MS = 60 * 60 * 1000;
/** How many recent log events the loop scans. Bounds a job's cost on a long-lived log. */
export const DEFAULT_SCAN_WINDOW = 1_000;

/** A fired alert as it was recorded. `seq` is the log position, and the loop's identity for it. */
export interface RaisedAlert {
  seq: number;
  rule: string;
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
  name: string;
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
    name: 'deployment-outcome',
    when: (alert) => alert.rule === 'deployment.outcome',
    action: 'rollback',
    cause: 'a release did not verify, failed, or left an unknown outcome',
    rationale:
      'the deployment subsystem raises this only for a release that is not confirmed running, and the last known-good release is the state to return to',
  },
  {
    name: 'span-error',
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
 * The actions the loop may perform. Each is a port: absent means the loop recommends and stops, so a
 * deployment that wires no rollback cannot have one performed on its behalf.
 *
 * Declared as function-valued properties rather than methods: the loop looks the action up by name and
 * calls it detached from the object, and a detached *method* is exactly the `this`-scoping hazard the
 * lint rule rejects.
 */
export interface RemediationActions {
  rollback?: (input: ActionInput) => Promise<ActionOutcome>;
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
  | 'remediated'
  | 'recommended'
  | 'blocked'
  | 'failed'
  | 'unresolved'
  | 'exhausted'
  | 'stopped';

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
  /** Where the outcome is recorded. Absent, the outcome is only in the event log. */
  knowledge?: RemediationKnowledgeSink;
  maxAttempts?: number;
  breakerThreshold?: number;
  breakerWindowMs?: number;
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
    const outcome = handledOutcome(entry);
    if (outcome === null) {
      continue;
    }
    if (outcome === 'remediated') {
      failures = 0;
    } else if (outcome === 'failed' || outcome === 'unresolved') {
      failures += 1;
    }
  }
  return failures;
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
  const verified = verification === null ? 'not verified' : `${verification.outcome}: ${verification.detail}`;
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
  const nowMs = Date.parse(deps.now?.() ?? new Date().toISOString());
  const at = new Date(nowMs).toISOString();

  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`remediation: maxAttempts must be a positive integer (got ${String(maxAttempts)})`);
  }
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new Error(`remediation: breakerThreshold must be a positive integer (got ${String(threshold)})`);
  }

  const entries = await deps.log.read(deps.scanWindow ?? DEFAULT_SCAN_WINDOW);

  const detected = entries.map(toRaisedAlert).filter((alert): alert is RaisedAlert => alert !== null);
  const handled = new Set(
    entries.filter((entry) => entry.type === REMEDIATION_HANDLED).map(alertSeqOf).filter(isNumber),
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

  // The breaker is checked before anything else is attempted, and it is the whole loop's breaker:
  // once it is open the loop acts on nothing, so a broken remediation cannot be re-run every tick.
  const breakerOpen = consecutiveFailures(entries, nowMs, windowMs) >= threshold;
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
          detail: `${String(threshold)} consecutive remediations failed within ${String(windowMs)}ms`,
        },
        at,
      });
    }
    return { detected: detected.length, handled: 0, results: [], breakerOpen: true };
  }

  const results: RemediationResult[] = [];
  for (const alert of pending) {
    const result = await remediateOne({
      deps,
      actor,
      alert,
      at,
      attempts: attempted.get(alert.seq) ?? 0,
      maxAttempts,
    });
    results.push(result);
  }

  return { detected: detected.length, handled: results.length, results, breakerOpen: false };
}

interface OneInput {
  deps: RemediationDeps;
  actor: string;
  alert: RaisedAlert;
  at: string;
  attempts: number;
  maxAttempts: number;
}

async function remediateOne(input: OneInput): Promise<RemediationResult> {
  const { deps, actor, alert, at, attempts, maxAttempts } = input;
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

  // 1. Kill switch. It stops the loop before the diagnosis is acted on — a switch that only stopped
  //    *some* actions would be a switch nobody could rely on.
  if (await killSwitchOn(deps, actor)) {
    return finish('stopped', 'a kill switch is enabled, so the loop acted on nothing');
  }

  // 2. Diagnose (rules first, and only rules — see the module comment).
  if (diagnosis.action === 'recommend') {
    return finish('recommended', `${diagnosis.cause}: ${diagnosis.rationale}`);
  }

  // 3. Bounded attempts: one alert is not retried forever.
  if (attempts >= maxAttempts) {
    return finish('exhausted', `already attempted ${String(attempts)} time(s), the bound is ${String(maxAttempts)}`);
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
      return finish('blocked', 'a rollback requires an approval and none is recorded for this alert');
    }
  }

  // 6. Act, through the port the deployment wired. No port, no action.
  const action = diagnosis.action === 'rollback' ? deps.actions?.rollback : deps.actions?.repair;
  if (action === undefined) {
    return finish('recommended', `no '${diagnosis.action}' action is wired, so nothing was attempted`);
  }

  const attemptNumber = attempts + 1;
  await deps.log.append({
    actor,
    type: REMEDIATION_ATTEMPTED,
    payload: { [ALERT_SEQUENCE_KEY]: alert.seq, rule: alert.rule, action: diagnosis.action, attempt: attemptNumber },
    at,
  });

  const outcome = await action({ alert, actor, attempt: attemptNumber });

  // 7. Verify. An applied action that nobody can confirm is `unresolved`, never `remediated`.
  const verification =
    outcome.status === 'applied' && deps.verify !== undefined
      ? await deps.verify({ alert, outcome, action: diagnosis.action })
      : null;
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
    return await switches.isEnabled('agent', actor);
  } catch {
    // A kill-switch store that cannot answer has not said "go": the safe direction is to stop.
    return true;
  }
}

/** Rule 8: a failed remediation is recorded so it is never retried blindly. */
async function recordKnowledge(deps: RemediationDeps, input: {
  alert: RaisedAlert;
  diagnosis: Diagnosis;
  outcome: RemediationOutcome;
  detail: string;
  at: string;
  attempts: number;
  reference?: string;
  projectId?: string;
}): Promise<void> {
  const sink = deps.knowledge;
  if (sink === undefined) {
    return;
  }
  const { alert, diagnosis, outcome } = input;
  const source = `remediation:${alert.rule}#${String(alert.seq)}`;
  const action = diagnosis.action;
  // With no project the item is scoped to the environment, which is the honest narrower claim.
  const scope: 'project' | 'environment' = input.projectId === undefined ? 'environment' : 'project';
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
