import { randomUUID } from 'node:crypto';

import type { AuthorizeRequest, PolicyContext } from '@buildasaas/policy';
import type { SandboxRunner } from '@buildasaas/sandbox';

import {
  AGENT_PATH_PROMPT_VERSIONS,
  agentPathCodePrompt,
  agentPathPlanPrompt,
  checkFailureReason,
  isProtectedPath,
  readWorkspace,
  truncatedReply,
} from './agent-path.js';
import type {
  AgentPathCheck,
  PathCompletion,
  PathModelSlot,
  WorkspaceChange,
  WorkspacePort,
} from './agent-path.js';
import { diffAgainst } from './diff.js';
import { evidenceRefsFor, runFinalAudit } from './final-audit.js';
import type {
  AuditChangedFile,
  AuditCheckEvidence,
  AuditSecretFinding,
  AuditSubmission,
  DeterministicAuditEvidence,
} from './final-audit.js';
import { isTestPath } from './paths.js';
import { StageOutcome } from './stage-outcome.js';
import { RunTrace } from './trace.js';
import type { TraceEntry } from './trace.js';
import type { Authorizer } from './types.js';

export interface SingleAgentAuditConfig {
  image: string;
  checks: readonly AgentPathCheck[];
  workspacePath?: string;
  fixedTests?: boolean;
  maxRevisions: number;
  egressAllowlist?: readonly string[];
}

/** One mandatory audit, as it is written to the durable history. */
export interface AuditHistoryEntry {
  attempt: number;
  at: string;
  verdict: 'APPROVE' | 'REJECT';
  malformed: boolean;
  issues: readonly string[];
  feedback: readonly string[];
  submission: AuditSubmission | null;
  evidence: DeterministicAuditEvidence;
}

export type SingleAgentStatus = 'succeeded' | 'unresolved' | 'failed';

export interface SingleAgentAuditReport {
  status: SingleAgentStatus;
  reason: string | null;
  attempts: number;
  audits: number;
  failedAttempts: number;
  finalVerdict: 'APPROVE' | 'REJECT' | null;
  auditHistory: readonly AuditHistoryEntry[];
  trace: readonly TraceEntry[];
  stageWallClockMs: {
    plan: number | null;
    code: number | null;
    test: number | null;
    review: number | null;
  };
  changedFiles: readonly string[];
  checks: readonly AuditCheckEvidence[];
  policyDenied: number;
  modelCalls: number;
}
export interface SingleAgentAuditDeps {
  coder: PathModelSlot;
  /** A model of a different declared family; it never writes code, it only audits the completion. */
  auditor: PathModelSlot;
  policy: Authorizer;
  workspace: WorkspacePort;
  runner: SandboxRunner;
  config: SingleAgentAuditConfig;
  runId: string;
  actor: string;
  spec: string;
  /** Durable audit history. A write that fails stops the run as failed rather than losing the record. */
  onAudit?: (entry: AuditHistoryEntry) => void | Promise<void>;
  now?: () => number;
}

interface AgentCandidate {
  summary: string;
  files: WorkspaceChange[];
  /** The coder's own declaration that it believes the task is complete. */
  done: boolean;
}

function parseJsonObject(text: string, finishReason: string | null | undefined, what: string): Record<string, unknown> {
  if (truncatedReply(finishReason)) {
    throw new StageOutcome('failed', `${what}'s reply was truncated (finish_reason: ${String(finishReason)})`);
  }
  if (text.trim() === '') {
    throw new StageOutcome('failed', `${what} returned empty content`);
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new StageOutcome('failed', `${what} returned no JSON object`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    throw new StageOutcome(
      'failed',
      `${what} returned unparseable JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new StageOutcome('failed', `${what} returned JSON that is not an object`);
  }
  return parsed as Record<string, unknown>;
}
function parseAgentCandidate(completion: PathCompletion): AgentCandidate {
  const parsed = parseJsonObject(completion.text, completion.finishReason, 'the coder');
  if (typeof parsed.done !== 'boolean') {
    throw new StageOutcome('failed', 'the coder did not say whether it is done (the "done" field must be a boolean)');
  }
  const summary = typeof parsed.summary === 'string' ? parsed.summary : 'no summary';
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new StageOutcome('failed', 'the coder returned no files');
  }
  const files: WorkspaceChange[] = parsed.files.map((entry) => {
    const file = (entry ?? {}) as { path?: unknown; content?: unknown };
    const path = typeof file.path === 'string' ? file.path.trim() : '';
    if (path === '' || typeof file.content !== 'string') {
      throw new StageOutcome('failed', 'the coder returned a file without a path or content');
    }
    return { path, content: file.content };
  });
  return { summary, files, done: parsed.done };
}

const SECRET_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: 'api-key-assignment', pattern: /api[_-]?key\s*[:=]\s*['"][^'"]{8,}['"]/i },
  { name: 'openai-style-key', pattern: /sk-[A-Za-z0-9_-]{16,}/ },
  { name: 'aws-access-key', pattern: /AKIA[0-9A-Z]{16}/ },
  { name: 'private-key-block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];
/** Secret-like patterns in the changed files. Only a path and a pattern name leave this function. */
function scanSecrets(
  current: ReadonlyMap<string, string>,
  changed: readonly string[],
): AuditSecretFinding[] {
  const findings: AuditSecretFinding[] = [];
  for (const path of changed) {
    const content = current.get(path) ?? '';
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(content)) {
        findings.push({ path, pattern: name });
      }
    }
  }
  return findings;
}

/** Added and removed line counts, with the common prefix and suffix trimmed. */
function lineDelta(before: string, after: string): { added: number; removed: number } {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  return { added: endB - start, removed: endA - start };
}

/** The criteria the task states, so the auditor maps its answers to the actual brief. */
function criteriaFrom(spec: string): string[] {
  return spec
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 40)
    .map((line) => (line.length > 300 ? `${line.slice(0, 300)}...` : line));
}
/**
 * One coding agent, iterating in the sandbox, with a mandatory final audit on every completion path.
 *
 * There is exactly one agent that writes code. The auditor is a separate role - a different declared
 * family and no write access - so verification is independent without introducing a second coder. A
 * rejected audit returns to the same agent with the auditor's feedback. When the budget is exhausted the
 * run is `unresolved`, never automatically accepted.
 */
export async function runSingleAgentWithFinalAudit(
  deps: SingleAgentAuditDeps,
): Promise<SingleAgentAuditReport> {
  const now = deps.now ?? ((): number => Date.now());
  const maxRevisions = deps.config.maxRevisions;
  if (!Number.isInteger(maxRevisions) || maxRevisions < 1) {
    throw new Error(`single-agent audit: maxRevisions must be an integer >= 1 (got ${String(maxRevisions)})`);
  }
  const fixedTests = deps.config.fixedTests === true;
  const trace = new RunTrace();
  const auditHistory: AuditHistoryEntry[] = [];
  const stageWallClockMs: {
    plan: number | null;
    code: number | null;
    test: number | null;
    review: number | null;
  } = { plan: null, code: null, test: null, review: null };
  let modelCalls = 0;
  let attempts = 0;
  let audits = 0;
  let failedAttempts = 0;
  let policyDecisions = 0;
  let policyDenied = 0;
  const deniedActions: string[] = [];
  let finalVerdict: 'APPROVE' | 'REJECT' | null = null;
  let status: SingleAgentStatus = 'unresolved';
  let reason: string | null = null;
  let checks: AuditCheckEvidence[] = [];
  let changedFiles: string[] = [];
  const report = (): SingleAgentAuditReport => ({
    status,
    reason,
    attempts,
    audits,
    failedAttempts,
    finalVerdict,
    auditHistory: [...auditHistory],
    trace: trace.all(),
    stageWallClockMs: { ...stageWallClockMs },
    changedFiles: [...changedFiles],
    checks: [...checks],
    policyDenied,
    modelCalls,
  });

  const authorize = (action: string, resource: string): void => {
    policyDecisions += 1;
    const context: PolicyContext = { trustLabel: 'untrusted' };
    const request: AuthorizeRequest = { actor: deps.actor, action, resource, context };
    const decision = deps.policy.authorize(request);
    if (decision.result !== 'allow') {
      policyDenied += 1;
      deniedActions.push(`${action} on ${resource}`);
      throw new StageOutcome('failed', `policy ${decision.result} for ${action} on ${resource} - ${decision.reason}`);
    }
  };
  const complete = async (
    slot: PathModelSlot,
    prompt: string,
    promptVersion: string,
    jsonObject = false,
  ): Promise<PathCompletion> => {
    modelCalls += 1;
    return slot.model.complete({
      tier: slot.tier,
      temperature: 0,
      promptVersion,
      prompt,
      ...(jsonObject ? { responseFormat: { type: 'json_object' as const } } : {}),
    });
  };

  try {
    const initialFiles = await readWorkspace(deps.workspace);
    const planStarted = now();
    const planCompletion = await complete(
      deps.coder,
      agentPathPlanPrompt(deps.spec, initialFiles, randomUUID()),
      AGENT_PATH_PROMPT_VERSIONS.plan,
    );
    stageWallClockMs.plan = now() - planStarted;
    if (truncatedReply(planCompletion.finishReason)) {
      throw new StageOutcome('failed', 'the planner returned a truncated plan');
    }
    const plan = planCompletion.text.trim();
    if (plan === '') {
      throw new StageOutcome('failed', 'the planner returned an empty plan');
    }
    trace.add({ stage: 'plan', event: 'planned', attempt: null, strategy: null, detail: 'prose plan' });
    await deps.workspace.snapshot();
    const baseline = initialFiles;
    const acceptanceCriteria = criteriaFrom(deps.spec);
    const fenceId = randomUUID();
    let findings: string[] = [];
    for (let attempt = 1; attempt <= maxRevisions; attempt += 1) {
      attempts = attempt;
      if (attempt > 1) {
        await deps.workspace.restore();
      }
      const codeStarted = now();
      const doneContract = [
        'Completion contract:',
        'Also include "done": boolean in the JSON object. Set it to true only when you believe the task is complete.',
        'Every "done": true, and every candidate whose checks pass, is followed by a mandatory final audit.',
        'If the audit rejects the work, you will be asked to revise it. You cannot bypass the audit.',
      ].join('\n');
      const codeCompletion = await complete(
        deps.coder,
        `${agentPathCodePrompt({
          spec: deps.spec,
          plan,
          files: baseline,
          findings,
          fenceId,
          ...(fixedTests ? { fixedTests } : {}),
        })}\n\n${doneContract}`,
        AGENT_PATH_PROMPT_VERSIONS.code,
        true,
      );
      stageWallClockMs.code = (stageWallClockMs.code ?? 0) + (now() - codeStarted);
      const candidate = parseAgentCandidate(codeCompletion);
      const dropping = fixedTests ? candidate.files.filter((file) => isTestPath(file.path)) : [];
      const files = candidate.files.filter((file) => !dropping.includes(file));
      if (files.length === 0) {
        throw new StageOutcome('failed', 'the coder returned no non-test files to run');
      }
      for (const file of files) {
        if (isProtectedPath(file.path)) {
          throw new StageOutcome('failed', `the coder wrote a protected path: ${file.path}`);
        }
        authorize('write', `workspace:${file.path}`);
        await deps.workspace.write(file.path, file.content);
      }
      const testStarted = now();
      checks = [];
      for (const check of deps.config.checks) {
        authorize('sandbox_exec', `sandbox:${check.name}`);
        const result = await deps.runner.run({
          image: deps.config.image,
          command: [...check.command],
          ...(deps.config.workspacePath === undefined ? {} : { workspace: deps.config.workspacePath }),
          ...(deps.config.egressAllowlist === undefined
            ? {}
            : { egressAllowlist: [...deps.config.egressAllowlist] }),
        });
        checks.push({
          name: check.name,
          command: check.command.join(' '),
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          passed: result.exitCode === 0 && !result.timedOut,
          stdout: result.stdout,
          stderr: result.stderr,
        });
      }
      stageWallClockMs.test = (stageWallClockMs.test ?? 0) + (now() - testStarted);

      const current = await readWorkspace(deps.workspace);
      const diff = diffAgainst(baseline, current);
      const changed: AuditChangedFile[] = [];
      for (const path of [...new Set([...baseline.keys(), ...current.keys()])].sort()) {
        const before = baseline.get(path);
        const after = current.get(path);
        if (before === after) {
          continue;
        }
        const delta = lineDelta(before ?? '', after ?? '');
        changed.push({ path, added: delta.added, removed: delta.removed });
      }
      changedFiles = changed.map((file) => file.path);
      const secretFindings = scanSecrets(current, changedFiles);
      const allPassed = checks.length > 0 && checks.every((check) => check.passed);
      trace.add({
        stage: 'code',
        event: 'candidate',
        attempt,
        strategy: null,
        detail: `${candidate.summary} - ${String(checks.filter((check) => check.passed).length)} of ${String(checks.length)} check(s) passed`,
      });
      if (!allPassed) {
        failedAttempts += 1;
        findings =
          checks.length === 0
            ? ['no checks were configured, so nothing passed']
            : checks
                .filter((check) => !check.passed)
                .map(
                  (check) =>
                    `${check.name} failed (exit ${String(check.exitCode)}${check.timedOut ? ', timed out' : ''}): ${checkFailureReason(check)}`,
                );
        reason = findings.join('; ');
      }
      if (!candidate.done && !allPassed) {
        trace.add({
          stage: 'code',
          event: 'stopped',
          attempt,
          strategy: null,
          detail: 'checks did not pass and the coder did not declare done',
        });
        continue;
      }
      const baseEvidence: Omit<DeterministicAuditEvidence, 'evidenceRefs'> = {
        acceptanceCriteria,
        changedFiles: changed,
        diff,
        checks,
        checksRanAfterLastWrite: checks.length > 0,
        policy: {
          decisions: policyDecisions,
          denied: policyDenied,
          deniedActions: [...deniedActions],
        },
        secretFindings,
      };
      const evidence: DeterministicAuditEvidence = {
        ...baseEvidence,
        evidenceRefs: evidenceRefsFor(baseEvidence),
      };
      const audit = await runFinalAudit({
        auditor: deps.auditor,
        spec: deps.spec,
        evidence,
        attempt,
      });
      audits += 1;
      const entry: AuditHistoryEntry = {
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
        reason = `the audit history could not be recorded: ${error instanceof Error ? error.message : String(error)}`;
        return report();
      }
      trace.add({
        stage: 'test',
        event: 'audit',
        attempt,
        strategy: null,
        detail: `${audit.decision.verdict}${audit.decision.malformed ? ' (malformed)' : ''}: ${audit.decision.feedback.join('; ')}`,
      });
      finalVerdict = audit.decision.verdict;
      if (audit.decision.verdict === 'APPROVE') {
        status = 'succeeded';
        reason = null;
        return report();
      }
      failedAttempts += 1;
      findings = [...audit.decision.feedback];
      reason = `the final audit rejected attempt ${String(attempt)}: ${findings.join('; ')}`;
    }
    const last = reason;
    status = 'unresolved';
    reason = `revision bound of ${String(maxRevisions)} exhausted; the final audit did not approve${
      finalVerdict === null ? ' (no audit ran)' : ''
    }${last === null ? '' : `: ${last}`}`;
    trace.add({
      stage: 'code',
      event: 'exhausted',
      attempt: maxRevisions,
      strategy: null,
      detail: reason,
    });
    return report();
  } catch (error) {
    if (error instanceof StageOutcome) {
      status = error.outcome;
      reason = error.message;
    } else {
      status = 'failed';
      reason = error instanceof Error ? error.message : String(error);
    }
    trace.add({
      stage: 'code',
      event: 'stopped',
      attempt: attempts === 0 ? null : attempts,
      strategy: null,
      detail: reason,
    });
    return report();
  }
}