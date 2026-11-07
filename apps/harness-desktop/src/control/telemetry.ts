import type { Approval, Event } from '@buildasaas/contracts';

import type { Criticality, RunArtifacts } from '../../shared/ipc.js';

export interface StageUsage {
  stage: string;
  calls: number;
  costUsd: number;
  tokensIn: number;
  cachedTokensIn: number;
  tokensOut: number;
}

export interface RunUsage extends Omit<StageUsage, 'stage'> {
  unknownCalls: number;
  byStage: StageUsage[];
}

const MODEL_USAGE_EVENT = 'model.usage';
const ORCHESTRATION_OUTCOME_EVENT = 'orchestration.outcome';

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export function summarizeUsage(events: readonly Event[]): RunUsage | null {
  const usage = events.filter((event) => event.type === MODEL_USAGE_EVENT);
  if (usage.length === 0) {
    return null;
  }
  const stages = new Map<string, StageUsage>();
  const total: RunUsage = {
    calls: 0,
    unknownCalls: 0,
    costUsd: 0,
    tokensIn: 0,
    cachedTokensIn: 0,
    tokensOut: 0,
    byStage: [],
  };
  for (const event of usage) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const stage = typeof payload.stage === 'string' ? payload.stage : 'unknown';
    const entry = stages.get(stage) ?? {
      stage,
      calls: 0,
      costUsd: 0,
      tokensIn: 0,
      cachedTokensIn: 0,
      tokensOut: 0,
    };
    entry.calls += 1;
    total.calls += 1;
    if (typeof payload.costUsd !== 'number') {
      total.unknownCalls += 1;
    }
    for (const target of [entry, total]) {
      target.costUsd += numberOr(payload.costUsd, 0);
      target.tokensIn += numberOr(payload.tokensIn, 0);
      target.cachedTokensIn += numberOr(payload.cachedTokensIn, 0);
      target.tokensOut += numberOr(payload.tokensOut, 0);
    }
    stages.set(stage, entry);
  }
  total.byStage = [...stages.values()];
  return total;
}

export interface RunOrchestration {
  routerVersion: string | null;
  strategy: string | null;
  finalStrategy: string | null;
  reasons: string[];
  escalations: { from: string; to: string; trigger: string; attempt: number | null; detail: string }[];
  anomalies: { kind: string; attempt: number | null; detail: string }[];
  stopReason: string | null;
  outcome: string | null;
  failureCause: string | null;
  revisionsUsed: number | null;
  decisions: number;
}

type Fields = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);

export function summarizeOrchestration(events: readonly Event[]): RunOrchestration | null {
  const outcomes = events.filter((event) => event.type === ORCHESTRATION_OUTCOME_EVENT);
  const newest = outcomes.at(-1);
  if (newest === undefined) {
    return null;
  }
  const payload = fields(newest.payload);
  const decision = fields(payload.decision);
  return {
    routerVersion: text(payload.routerVersion),
    strategy: text(decision.strategy),
    finalStrategy: text(payload.finalStrategy),
    reasons: Array.isArray(decision.reasons)
      ? decision.reasons.filter((reason): reason is string => typeof reason === 'string')
      : [],
    escalations: list(payload.escalations).map((escalation) => ({
      from: text(escalation.from) ?? 'unknown',
      to: text(escalation.to) ?? 'unknown',
      trigger: text(escalation.trigger) ?? 'unknown',
      attempt: count(escalation.attempt),
      detail: text(escalation.detail) ?? '',
    })),
    anomalies: list(payload.anomalies).map((anomaly) => ({
      kind: text(anomaly.kind) ?? 'unknown',
      attempt: count(anomaly.attempt),
      detail: text(anomaly.detail) ?? '',
    })),
    stopReason: text(payload.stopReason),
    outcome: text(payload.outcome),
    failureCause: text(payload.failureCause),
    revisionsUsed: count(payload.revisionsUsed),
    decisions: outcomes.length,
  };
}

const SENSITIVE =
  /(^|\/)(auth|authorization|security|policy|policies|secrets?|credentials?|migrations?|infra|deploy(?:ment)?s?|\.github\/workflows|docker|compose)(\/|\.|-|$)/i;
const SENSITIVE_FILE =
  /(^|\/)(\.env[^/]*|Dockerfile|docker-compose[^/]*|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|tsconfig[^/]*|vite\.config[^/]*)(\/|$)/i;
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

function dependencyChange(before: string | null, after: string): boolean {
  const read = (text: string | null): Record<string, unknown> | null => {
    if (text === null) {
      return null;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const left = read(before);
  const right = read(after);
  if (left === null || right === null) {
    return false;
  }
  return DEPENDENCY_FIELDS.some(
    (field) => JSON.stringify(left[field] ?? {}) !== JSON.stringify(right[field] ?? {}),
  );
}

/**
 * A transparent, intentionally conservative criticality rule. It is a presentation aid, not a policy:
 * the policy engine and the approval inbox remain authoritative.
 */
export function classifyCriticality(
  artifacts: RunArtifacts | null | undefined,
  approvals: readonly Approval[],
): Criticality {
  const reasons: string[] = [];
  let level: Criticality['level'] = 'routine';
  const raise = (next: Criticality['level'], reason: string): void => {
    reasons.push(reason);
    if (next === 'critical' || (next === 'elevated' && level === 'routine')) {
      level = next;
    }
  };

  if (approvals.length > 0) {
    raise('critical', `${String(approvals.length)} human approval gate(s) were raised for this run`);
  }
  if (artifacts?.verification !== null && artifacts?.verification !== undefined) {
    if (!artifacts.verification.accepted) {
      raise('critical', 'the independent reviewer did not accept the final build');
    }
    if (!artifacts.verification.independent) {
      raise('critical', 'the reviewer was not independent of the coder');
    }
  }

  let filesChanged = 0;
  let charsChanged = 0;
  const seen = new Set<string>();
  for (const build of artifacts?.builds ?? []) {
    for (const file of build.files) {
      if (seen.has(file.path)) {
        continue;
      }
      seen.add(file.path);
      filesChanged += 1;
      charsChanged += Math.abs(file.after.length - (file.before?.length ?? 0));
      if (/(^|\/)package\.json$/i.test(file.path)) {
        if (dependencyChange(file.before, file.after)) {
          raise('critical', `dependencies changed: ${file.path}`);
        } else {
          raise('elevated', `project manifest changed: ${file.path}`);
        }
      }
      if (SENSITIVE.test(file.path) || SENSITIVE_FILE.test(file.path)) {
        raise('critical', `sensitive path changed: ${file.path}`);
      }
      if (file.before === null) {
        raise('elevated', `new file created: ${file.path}`);
      }
      if (file.before !== null && file.after.trim() === '') {
        raise('critical', `file contents removed: ${file.path}`);
      }
    }
  }
  if (filesChanged > 25 || charsChanged > 200_000) {
    raise('critical', `large change: ${String(filesChanged)} files, ${String(charsChanged)} characters`);
  } else if (filesChanged > 10 || charsChanged > 50_000) {
    raise('elevated', `sizeable change: ${String(filesChanged)} files, ${String(charsChanged)} characters`);
  }
  for (const build of artifacts?.builds ?? []) {
    if (build.knownLimitations.length > 0) {
      raise('elevated', `known limitations: ${build.knownLimitations.join('; ')}`);
    }
  }
  if ((artifacts?.plan?.openQuestions.length ?? 0) > 0) {
    raise('elevated', `the plan left ${String(artifacts?.plan?.openQuestions.length ?? 0)} open question(s)`);
  }
  return { level, reasons: [...new Set(reasons)] };
}
