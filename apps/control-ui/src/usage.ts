import type { Event } from '@buildasaas/contracts';

/**
 * What a run spent on models, summed from its `model.usage` events (one per call, appended by the
 * worker's agent path). A call whose port reported no usage is counted apart as unknown, never as zero:
 * a total that silently left calls out would understate the spend.
 */
export interface StageUsage {
  stage: string;
  calls: number;
  /** Calls for which no usable cost estimate was recorded. */
  unknownCalls: number;
  costUsd: number;
  tokensIn: number;
  cachedTokensIn: number;
  tokensOut: number;
}

/** The same sums for one specialist (planner, QA, coder, reviewer, governance…), across stages. */
export interface SpecialistUsage extends Omit<StageUsage, 'stage'> {
  specialist: string;
}

export interface RunUsage extends Omit<StageUsage, 'stage'> {
  byStage: StageUsage[];
  /** Empty when no call named its specialist (a record written before specialists were recorded). */
  bySpecialist: SpecialistUsage[];
}

const MODEL_USAGE_EVENT = 'model.usage';

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const empty = (): Omit<StageUsage, 'stage'> => ({
  calls: 0,
  unknownCalls: 0,
  costUsd: 0,
  tokensIn: 0,
  cachedTokensIn: 0,
  tokensOut: 0,
});

export function summarizeUsage(events: readonly Event[]): RunUsage | null {
  const usage = events.filter((event) => event.type === MODEL_USAGE_EVENT);
  if (usage.length === 0) {
    return null;
  }
  const stages = new Map<string, StageUsage>();
  const specialists = new Map<string, SpecialistUsage>();
  const total: RunUsage = { ...empty(), byStage: [], bySpecialist: [] };
  let named = false;
  for (const event of usage) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const stage = typeof payload.stage === 'string' ? payload.stage : 'unknown';
    const specialist = typeof payload.specialist === 'string' ? payload.specialist : 'unknown';
    named ||= typeof payload.specialist === 'string';
    const byStage = stages.get(stage) ?? { stage, ...empty() };
    const bySpecialist = specialists.get(specialist) ?? { specialist, ...empty() };
    const costKnown = typeof payload.costUsd === 'number' && Number.isFinite(payload.costUsd) && payload.costUsd >= 0;
    for (const target of [byStage, bySpecialist, total]) {
      target.calls += 1;
      if (costKnown) target.costUsd += payload.costUsd as number;
      else target.unknownCalls += 1;
      target.tokensIn += numberOr(payload.tokensIn, 0);
      target.cachedTokensIn += numberOr(payload.cachedTokensIn, 0);
      target.tokensOut += numberOr(payload.tokensOut, 0);
    }
    stages.set(stage, byStage);
    specialists.set(specialist, bySpecialist);
  }
  total.byStage = [...stages.values()];
  total.bySpecialist = named ? [...specialists.values()] : [];
  return total;
}

export function formatUsd(value: number): string {
  if (value > 0 && value < 0.000001) return '<$0.000001';
  return `$${value.toFixed(value !== 0 && value < 0.0001 ? 6 : value !== 0 && value < 0.01 ? 4 : 2)}`;
}

/** Render a known subtotal without presenting it as the cost of calls with unknown prices. */
export function formatUsageCost(usage: Pick<StageUsage, 'calls' | 'unknownCalls' | 'costUsd'>): string {
  if (usage.unknownCalls === usage.calls) return 'Unknown';
  return `${formatUsd(usage.costUsd)}${usage.unknownCalls > 0 ? ' + unknown' : ''}`;
}

/** A part of a run's brief the rules guard declined, with the rule it conflicts with. */
export interface DeclinedPart {
  specification: string;
  rule: string;
  why: string;
}

const GOVERNANCE_DECLINED_EVENT = 'governance.declined';

/**
 * The parts of a run's brief its rules guard declined, from its `governance.declined` events. An entry
 * that does not quote both the brief and a rule is not shown: it would be a decline without its reason.
 */
export function declinedParts(events: readonly Event[]): DeclinedPart[] {
  const parts: DeclinedPart[] = [];
  for (const event of events) {
    if (event.type !== GOVERNANCE_DECLINED_EVENT) {
      continue;
    }
    const listed = (event.payload as { parts?: unknown } | null)?.parts;
    for (const part of Array.isArray(listed) ? (listed as unknown[]) : []) {
      const entry = (part ?? {}) as Record<string, unknown>;
      if (typeof entry.specification === 'string' && typeof entry.rule === 'string') {
        parts.push({
          specification: entry.specification,
          rule: entry.rule,
          why: typeof entry.why === 'string' ? entry.why : '',
        });
      }
    }
  }
  return parts;
}

/** A run another run is linked to by the platform's own naming: research → build → release. */
export interface RelatedRun {
  runId: string;
  relation: string;
}

/**
 * The runs this one may lead to or come from. The worker names them deterministically — an approved
 * research scope starts `build-<research run>`, a reviewed build's `package` stage queues
 * `release-<build run>` — so they are candidates to look up, shown only when they exist.
 */
export function relatedRunCandidates(run: { runId: string; kind: string }): RelatedRun[] {
  const { runId, kind } = run;
  switch (kind) {
    case 'research':
      return [{ runId: `build-${runId}`, relation: 'the build its approved scope started' }];
    case 'build':
      return [
        ...(runId.startsWith('build-') && runId.length > 'build-'.length
          ? [{ runId: runId.slice('build-'.length), relation: 'the research it was built from' }]
          : []),
        { runId: `release-${runId}`, relation: 'its release' },
      ];
    case 'release':
      return runId.startsWith('release-') && runId.length > 'release-'.length
        ? [{ runId: runId.slice('release-'.length), relation: 'the build it releases' }]
        : [];
    default:
      return [];
  }
}
