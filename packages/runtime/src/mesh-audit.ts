import type { AuthorizeRequest } from '@buildasaas/policy';
import type { SandboxRunRequest, SandboxRunner } from '@buildasaas/sandbox';

import { buildAgentPath, readWorkspace } from './agent-path.js';
import type { AgentPathDeps, PathModelSlot, PathReport, WorkspacePort } from './agent-path.js';
import { diffAgainst } from './diff.js';
import { criteriaFrom, deterministicAuditEvidence, redactSecrets, runFinalAudit } from './final-audit.js';
import type { AuditCheckEvidence, AuditSubmission, DeterministicAuditEvidence } from './final-audit.js';
import { StageOutcome } from './stage-outcome.js';
import type { TraceEntry } from './trace.js';
import type { Authorizer, StageContext } from './types.js';

/**
 * Configuration G: configuration D's adaptive orchestration **plus** a mandatory, independent,
 * fail-closed final audit after the mesh's review and test steps.
 *
 * D already routes, plans, codes, tests and reviews. G does not replace any of that. It adds one
 * runtime gate on the completion path: after every D stage has run, the runtime builds deterministic
 * evidence from what actually happened — the real diff, the real sandbox commands and exit codes, the
 * real policy decisions and a secret scan — and a different declared model family must answer the ten
 * mandatory questions with citations that evidence supplies. A model's `APPROVE` is necessary, never
 * sufficient: a failed check, absent test evidence, a skipped check, a denied policy action, a finding
 * the evidence refutes or uncertainty all reject regardless of the verdict.
 *
 * The seal cannot be opened by declaration:
 * - the D path must have completed; a path that threw is never audited into a success;
 * - the audit call itself is authorised first;
 * - a rejected audit sends the run back for another bounded D attempt with the auditor's feedback in
 *   its first code prompt;
 * - an exhausted audit budget is `unresolved`, never accepted;
 * - a durable-history write that fails ends the run `failed`, because a lost record is not an approval.
 */

export const MESH_AUDIT_STAGES = ['plan', 'code', 'test', 'review'] as const;
export type MeshAuditStage = (typeof MESH_AUDIT_STAGES)[number];

/** One mandatory audit, as it is written to the durable history. */
export interface MeshAuditHistoryEntry {
  /** Which D-plus-audit attempt this audit judged (1-based). */
  attempt: number;
  at: string;
  verdict: 'APPROVE' | 'REJECT';
  malformed: boolean;
  issues: readonly string[];
  feedback: readonly string[];
  submission: AuditSubmission | null;
  evidence: DeterministicAuditEvidence;
}

export type MeshAuditStatus = 'succeeded' | 'unresolved' | 'failed';

export interface MeshAuditReport {
  status: MeshAuditStatus;
  reason: string | null;
  /** Entire D paths attempted. Never zero once the loop has started. */
  attempts: number;
  /** Mandatory audits actually run. */
  audits: number;
  /** Audits that did not approve. */
  auditRejections: number;
  /** D revisions that failed, plus audits that rejected: every refused candidate. */
  failedAttempts: number;
  finalVerdict: 'APPROVE' | 'REJECT' | null;
  auditHistory: readonly MeshAuditHistoryEntry[];
  trace: readonly TraceEntry[];
  stageWallClockMs: Readonly<Record<MeshAuditStage, number | null>>;
  changedFiles: readonly string[];
  checks: readonly AuditCheckEvidence[];
  policyDecisions: number;
  policyDenied: number;
  secretFindings: number;
  /** The last D path's own report, kept for routing and outcome analysis. */
  pathReport: PathReport | null;
  /** Every model call: the D path's revisions and reviews, plus each audit. */
  modelCalls: number;
  /** The measured spend, or `null` when any call did not report its cost. */
  costUsd: number | null;
}

export interface MeshAuditDeps extends AgentPathDeps {
  /** A model of a different declared family from the coder; it never writes code. */
  auditor: PathModelSlot;
  /** The D stages to run. Defaults to all four. */
  stages?: readonly MeshAuditStage[];
  /** How many complete D-plus-audit attempts are allowed. Defaults to 2; an exhausted budget is unresolved. */
  maxAuditAttempts?: number;
  /** Durable audit history. A write that fails stops the run as failed rather than losing the record. */
  onAudit?: (entry: MeshAuditHistoryEntry) => void | Promise<void>;
}

interface PolicyRecord {
  decisions: number;
  denied: number;
  deniedActions: string[];
}

/** Every sandbox execution the run made, with the write count it saw when it started. */
interface SandboxExecution {
  command: string;
  exitCode: number;
  timedOut: boolean;
  passed: boolean;
  stdout: string;
  stderr: string;
  /** `writeCount` when this command began; equal to the final count means it ran after the last write. */
  writesBefore: number;
}

function context(runId: string, stageKey: string): StageContext {
  const span = { setAttribute: (): void => undefined };
  return { runId, stageKey, params: {}, span: span as unknown as StageContext['span'] };
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}...` : trimmed;
}

function assertAttempts(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`mesh audit: maxAuditAttempts must be an integer >= 1 (got ${String(value)})`);
  }
  return value;
}

/** A policy that records every decision it makes while still making it. */
function recordingPolicy(inner: Authorizer, record: PolicyRecord): Authorizer {
  return {
    authorize: (request) => {
      record.decisions += 1;
      const decision = inner.authorize(request);
      if (decision.result !== 'allow') {
        record.denied += 1;
        record.deniedActions.push(`${request.action} on ${request.resource}`);
      }
      return decision;
    },
  };
}

/** A workspace that counts writes, so "the checks ran after the last edit" is observed, not asserted. */
function recordingWorkspace(
  inner: WorkspacePort,
  counts: { writes: number },
): WorkspacePort {
  return {
    list: () => inner.list(),
    read: (path) => inner.read(path),
    write: async (path, content) => {
      await inner.write(path, content);
      counts.writes += 1;
    },
    snapshot: () => inner.snapshot(),
    restore: () => inner.restore(),
  };
}

/** A sandbox runner that keeps every real command and result for the audit evidence. */
function recordingRunner(
  inner: SandboxRunner,
  executions: SandboxExecution[],
  counts: { writes: number },
): SandboxRunner {
  return {
    async run(request: SandboxRunRequest) {
      const writesBefore = counts.writes;
      const result = await inner.run(request);
      executions.push({
        command: request.command.join(' '),
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        passed: result.exitCode === 0 && !result.timedOut,
        stdout: result.stdout,
        stderr: result.stderr,
        writesBefore,
      });
      return result;
    },
  };
}

/**
 * Run configuration G: the D mesh path, then the mandatory final audit, bounded and fail-closed.
 *
 * The path is built fresh for every attempt, with the auditor's rejected feedback carried into the
 * first code prompt. That is a real retry of the same system on the same task, not a second gate on a
 * cached result.
 */
export async function runAdaptiveWithFinalAudit(deps: MeshAuditDeps): Promise<MeshAuditReport> {
  if (deps.coder.family === deps.auditor.family) {
    throw new Error('mesh audit: auditor must be from a different family');
  }
  const maxAttempts = assertAttempts(deps.maxAuditAttempts ?? 2);
  const stages = deps.stages ?? MESH_AUDIT_STAGES;
  const now = deps.now ?? ((): number => Date.now());
  const traceEntries: TraceEntry[] = [];
  const auditHistory: MeshAuditHistoryEntry[] = [];
  const stageWallClockMs: Record<MeshAuditStage, number | null> = {
    plan: null,
    code: null,
    test: null,
    review: null,
  };
  const policy: PolicyRecord = { decisions: 0, denied: 0, deniedActions: [] };
  let attempts = 0;
  let audits = 0;
  let auditRejections = 0;
  let failedAttempts = 0;
  let finalVerdict: 'APPROVE' | 'REJECT' | null = null;
  let status: MeshAuditStatus = 'unresolved';
  let reason: string | null = null;
  let changedFiles: string[] = [];
  let checks: AuditCheckEvidence[] = [];
  let secretFindings = 0;
  let lastPathReport: PathReport | null = null;
  let pathModelCalls = 0;
  let auditModelCalls = 0;
  let spentUsd = 0;
  let costUnknown = false;
  let lastFeedback: string[] = [];

  const report = (): MeshAuditReport => ({
    status,
    reason: reason === null ? null : redactSecrets(reason),
    attempts,
    audits,
    auditRejections,
    failedAttempts,
    finalVerdict,
    auditHistory: [...auditHistory],
    trace: traceEntries.map((entry) => ({ ...entry, detail: redactSecrets(entry.detail) })),
    stageWallClockMs: { ...stageWallClockMs },
    changedFiles: [...changedFiles],
    checks: [...checks],
    policyDecisions: policy.decisions,
    policyDenied: policy.denied,
    secretFindings,
    pathReport: lastPathReport,
    modelCalls: pathModelCalls + auditModelCalls,
    costUsd: costUnknown ? null : spentUsd,
  });

  // The pristine tree as copied in. The audit compares against this, never against a later attempt's
  // post-QA baseline, so a file the first attempt invented is still a change on the second.
  const initialFiles = await readWorkspace(deps.workspace);
  // Save the starting state first, so a retry can restore it even when the first attempt failed before
  // its own code stage took a snapshot.
  await deps.workspace.snapshot();

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt;
    if (attempt > 1) {
      // Back to the state this run started from: a retry is a fresh D path, not a continuation of the
      // rejected workspace with the old files still in it.
      await deps.workspace.restore();
      traceEntries.push({
        stage: 'plan',
        event: 'resumed',
        attempt: null,
        strategy: null,
        detail: `attempt ${String(attempt)}: restored the workspace and carried ${String(lastFeedback.length)} audit finding(s) into the coder's first prompt`,
      });
    }

    const counts = { writes: 0 };
    const executions: SandboxExecution[] = [];
    const workspace = recordingWorkspace(deps.workspace, counts);
    const runner = recordingRunner(deps.runner, executions, counts);
    const pathPolicy = recordingPolicy(deps.policy, policy);
    const path = buildAgentPath({
      ...deps,
      policy: pathPolicy,
      workspace,
      runner,
      config: {
        ...deps.config,
        ...(attempt === 1 || lastFeedback.length === 0 ? {} : { auditFeedback: lastFeedback }),
      },
    });

    let pathFailure: unknown = null;
    const attemptStarted = now();
    try {
      for (const stage of stages) {
        const stageStarted = now();
        try {
          await path.handlers[stage].run(context(deps.runId, stage));
        } finally {
          const elapsed = now() - stageStarted;
          stageWallClockMs[stage] = (stageWallClockMs[stage] ?? 0) + elapsed;
        }
      }
    } catch (error) {
      pathFailure = error;
    }
    traceEntries.push(...path.trace());
    const pathReport = path.report();
    lastPathReport = pathReport;
    pathModelCalls += pathReport.modelCalls;
    if (pathReport.costUsd === null) {
      costUnknown = true;
    } else {
      spentUsd += pathReport.costUsd;
    }

    if (pathFailure !== null) {
      // The D path did not complete, so there is no completion for the audit to gate. Fail closed: the
      // run keeps D's own outcome and is never turned into a success.
      const declared = pathFailure instanceof StageOutcome ? pathFailure.outcome : 'failed';
      status = declared === 'unresolved' ? 'unresolved' : 'failed';
      const message =
        pathFailure instanceof Error
          ? pathFailure.message.trim()
          : typeof pathFailure === 'string'
            ? pathFailure.trim()
            : 'a non-Error value was thrown';
      reason =
        message === ''
          ? `configuration G: the D path ended ${status} without a message`
          : `configuration G: the D path ended ${status}: ${message}`;
      traceEntries.push({
        stage: 'code',
        event: 'stopped',
        attempt,
        strategy: null,
        detail: reason,
      });
      return report();
    }

    // D completed. Build the deterministic evidence from the real workspace and the real commands.
    const current = await readWorkspace(workspace);
    const diff = diffAgainst(initialFiles, current);
    checks = executions.map((execution, index) => ({
      name: `check-${String(index + 1)}`,
      command: execution.command,
      exitCode: execution.exitCode,
      timedOut: execution.timedOut,
      passed: execution.passed,
      stdout: execution.stdout,
      stderr: execution.stderr,
    }));
    const checksRanAfterLastWrite =
      executions.length > 0 && executions.some((execution) => execution.writesBefore === counts.writes);

    // The audit itself is an action, so it is authorised first. A denial is a confirmed refusal: no
    // model is asked and the run cannot complete.
    const authorizationRequest: AuthorizeRequest = {
      actor: deps.actor,
      action: 'read',
      resource: 'model:final-auditor',
      context: { trustLabel: 'untrusted' },
    };
    const auditAuthorization = pathPolicy.authorize(authorizationRequest);
    if (auditAuthorization.result !== 'allow') {
      status = 'failed';
      reason = `configuration G: the access policy ${auditAuthorization.result} the final audit - ${auditAuthorization.reason}`;
      traceEntries.push({
        stage: 'review',
        event: 'audit',
        attempt,
        strategy: null,
        detail: reason,
      });
      return report();
    }

    const evidence = deterministicAuditEvidence({
      acceptanceCriteria: criteriaFrom(deps.spec),
      baseline: initialFiles,
      current,
      diff,
      checks,
      checksRanAfterLastWrite,
      policy: {
        decisions: policy.decisions,
        denied: policy.denied,
        deniedActions: [...policy.deniedActions],
      },
    });
    changedFiles = evidence.changedFiles.map((file) => file.path);
    secretFindings = evidence.secretFindings.length;
    // The report carries the evidence the auditor saw: already sanitised, so a secret-like value cannot
    // reach the run record through the check output either.
    checks = [...evidence.checks];

    let audit;
    try {
      audit = await runFinalAudit({
        auditor: deps.auditor,
        spec: deps.spec,
        evidence,
        attempt,
      });
    } catch (error) {
      status = 'failed';
      reason = `configuration G: the final audit could not run: ${
        error instanceof Error ? error.message : String(error)
      }`;
      traceEntries.push({
        stage: 'review',
        event: 'audit',
        attempt,
        strategy: null,
        detail: reason,
      });
      return report();
    }
    audits += 1;
    auditModelCalls += 1;
    if (typeof audit.completion?.costUsd === 'number') {
      spentUsd += audit.completion.costUsd;
    } else if (audit.completion !== null) {
      costUnknown = true;
    }

    const entry: MeshAuditHistoryEntry = {
      attempt,
      at: new Date(now()).toISOString(),
      verdict: audit.decision.verdict,
      malformed: audit.decision.malformed,
      issues: audit.decision.issues.map((issue) => `${issue.kind}: ${issue.detail}`),
      feedback: [...audit.decision.feedback],
      submission: audit.decision.submission,
      evidence,
    };
    auditHistory.push(entry);
    try {
      await deps.onAudit?.(entry);
    } catch (error) {
      status = 'failed';
      finalVerdict = audit.decision.verdict;
      auditHistory.pop();
      reason = `the audit history could not be recorded: ${
        error instanceof Error ? error.message : String(error)
      }`;
      traceEntries.push({
        stage: 'review',
        event: 'audit',
        attempt,
        strategy: null,
        detail: reason,
      });
      return report();
    }

    finalVerdict = audit.decision.verdict;
    traceEntries.push({
      stage: 'review',
      event: 'audit',
      attempt,
      strategy: pathReport.orchestration?.finalStrategy ?? null,
      detail: `${audit.decision.verdict}${audit.decision.malformed ? ' (malformed)' : ''}: ${clip(
        audit.decision.feedback.join('; '),
        2_000,
      )}`,
    });

    if (audit.decision.verdict === 'APPROVE') {
      status = 'succeeded';
      reason = null;
      return report();
    }

    auditRejections += 1;
    failedAttempts += 1;
    lastFeedback = [...audit.decision.feedback];
    reason = `the final audit rejected attempt ${String(attempt)}: ${lastFeedback.join('; ')}`;
    if (attempt < maxAttempts) {
      traceEntries.push({
        stage: 'review',
        event: 'review',
        attempt,
        strategy: pathReport.orchestration?.finalStrategy ?? null,
        detail: `audit rejected the completed D path (${String(now() - attemptStarted)} ms); retrying with its feedback`,
      });
    }
  }

  status = 'unresolved';
  reason =
    `audit budget of ${String(maxAttempts)} attempt(s) exhausted; the final audit did not approve` +
    (lastFeedback.length === 0 ? '' : `: ${lastFeedback.join('; ')}`);
  traceEntries.push({
    stage: 'review',
    event: 'exhausted',
    attempt: maxAttempts,
    strategy: lastPathReport?.orchestration?.finalStrategy ?? null,
    detail: reason,
  });
  return report();
}
