import type { Event } from '@buildasaas/contracts';

/**
 * What a run spent on models, summed from its `model.usage` events (one per call, appended by the
 * worker's agent path). A call whose port reported no usage is counted apart as unknown, never as zero:
 * a total that silently left calls out would understate the spend.
 */
export interface StageUsage {
  stage: string;
  calls: number;
  costUsd: number;
  tokensIn: number;
  cachedTokensIn: number;
  tokensOut: number;
}

export interface RunUsage extends Omit<StageUsage, 'stage'> {
  /** Calls whose cost was not reported. */
  unknownCalls: number;
  byStage: StageUsage[];
}

const MODEL_USAGE_EVENT = 'model.usage';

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

export function formatUsd(value: number): string {
  return `$${value.toFixed(value !== 0 && value < 0.01 ? 4 : 2)}`;
}
