import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { assertInsideRoot } from '@buildasaas/sandbox';
import {
  HttpSourceFetcher,
  PoliteFetcher,
} from '@buildasaas/research';
import type { ResearchBrief, Source, SourceCategory, WebFetcher } from '@buildasaas/research';
import { StageOutcome } from '@buildasaas/runtime';
import type { Authorizer, StageContext, StageHandler } from '@buildasaas/runtime';

import { modelConceptAnalyst, modelSignalAxisDeriver } from './analysts.js';
import type { AnalystModel } from './analysts.js';
import {
  modelArchitectureAnalyst,
  modelGrowthAnalyst,
  modelImplementationAnalyst,
  modelOperationsAnalyst,
  modelVerificationAnalyst,
} from './phase-analysts.js';
import { MasterPipeline } from './pipeline.js';
import { persistMasterResult } from './persist.js';
import type { PhasePersistReport } from './persist.js';
import type { MasterResult } from './types.js';

export const PHASE_STAGES = ['phases', 'phases-persist'] as const;

export interface PhasePathConfig {
  /** Where the generated phase artifact is written, outside any run workspace. */
  artifactRoot: string;
  /** The principal every per-source `web_fetch` authorization is made as. */
  actor: string;
  /** When true, the phase analysts use the configured model; otherwise the deterministic baselines. */
  modelAnalysis: boolean;
  /**
   * `PHASE_MODEL_ANALYSTS=1`. Separate from `modelAnalysis` on purpose: `modelAnalysis` turns on the
   * Phase-1/2 analysts (axes, concept scores), while this turns on the Phase-4–8 analysts as well. A
   * worker without a provider keeps booting deterministically either way.
   */
  modelPhaseAnalysts: boolean;
}

export interface PhasePathPorts {
  pool: Parameters<typeof persistMasterResult>[0];
  /** Per-source authorization; the phase stage refuses before a fetch it may not make. */
  policy: Authorizer;
  fetcher?: WebFetcher;
  /** Required when `modelAnalysis` is true; satisfies `AnalystModel` structurally. */
  model?: AnalystModel;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function runSegment(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  const prefix = safe === '' ? 'run' : safe.slice(0, 96);
  return `${prefix}-${createHash('sha256').update(runId).digest('hex').slice(0, 16)}`;
}

/**
 * Durable handoff between `phases` and `phases-persist`.
 *
 * The file lives outside the run workspace and is guarded against escaping its configured root, so
 * a caller cannot make the worker write elsewhere. A redelivered `phases` rewrites the same path.
 */
export class PhaseArtifactStore {
  constructor(private readonly root: string) {}

  private pathFor(runId: string): string {
    const target = resolve(join(this.root, 'runs', runSegment(runId), 'phases.json'));
    return assertInsideRoot(target, this.root, 'phase artifact');
  }

  write(runId: string, result: MasterResult): void {
    const target = this.pathFor(runId);
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, JSON.stringify({ v: 1, runId, result }), { encoding: 'utf8', mode: 0o600 });
    // Windows `rename` does not always replace an existing target; a redelivered `phases` must
    // overwrite its own record, not fail on it.
    rmSync(target, { force: true });
    renameSync(temporary, target);
  }

  read(runId: string): MasterResult | undefined {
    const target = this.pathFor(runId);
    if (!existsSync(target)) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(readFileSync(target, 'utf8'));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { v?: unknown }).v !== 1 ||
      (parsed as { runId?: unknown }).runId !== runId
    ) {
      throw new Error(`phase artifact for run '${runId}' is malformed or belongs to another run`);
    }
    const result = (parsed as { result?: unknown }).result;
    if (
      typeof result !== 'object' ||
      result === null ||
      typeof (result as { productId?: unknown }).productId !== 'string' ||
      typeof (result as { phase1?: unknown }).phase1 !== 'object'
    ) {
      throw new Error(`phase artifact for run '${runId}' is not a MasterResult`);
    }
    return result as MasterResult;
  }
}

/**
 * `PHASE_PATH=1` registers the phase pipeline in the worker. The artifact root is required: a writer
 * must not silently pick a directory. `PHASE_ARTIFACT_ROOT` names it explicitly; the research root is
 * accepted as a fallback because both are run-scoped artifact trees.
 */
export function loadPhasePathConfig(
  env: NodeJS.ProcessEnv = process.env,
): PhasePathConfig | undefined {
  if ((env.PHASE_PATH ?? '').trim() !== '1') {
    return undefined;
  }
  const root =
    nonEmpty(env.PHASE_ARTIFACT_ROOT) ??
    nonEmpty(env.RESEARCH_ARTIFACT_ROOT) ??
    nonEmpty(env.AGENT_PATH_ROOT);
  if (root === undefined) {
    throw new Error(
      'PHASE_PATH=1 requires PHASE_ARTIFACT_ROOT (or RESEARCH_ARTIFACT_ROOT / AGENT_PATH_ROOT)',
    );
  }
  return {
    artifactRoot: resolve(root),
    actor: nonEmpty(env.PHASE_ACTOR) ?? 'system:pipeline',
    modelAnalysis: (env.PHASE_MODEL_ANALYSIS ?? '').trim() === '1',
    modelPhaseAnalysts: (env.PHASE_MODEL_ANALYSTS ?? '').trim() === '1',
  };
}

const CATEGORIES: ReadonlySet<string> = new Set<SourceCategory>([
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
]);

function parseRequest(context: StageContext): { brief: ResearchBrief; sources: Source[] } {
  const goal = nonEmpty(context.params.goal);
  const market = nonEmpty(context.params.market);
  if (goal === undefined || market === undefined) {
    throw new StageOutcome('failed', 'phases: params.goal and params.market are required');
  }
  if (!Array.isArray(context.params.sources) || context.params.sources.length === 0) {
    throw new StageOutcome('failed', 'phases: params.sources must name at least one https source');
  }
  const sources: Source[] = [];
  for (const [index, entry] of context.params.sources.entries()) {
    if (typeof entry !== 'object' || entry === null) {
      throw new StageOutcome('failed', `phases: source ${String(index)} must be an object`);
    }
    const url = nonEmpty((entry as { url?: unknown }).url);
    if (url === undefined) {
      throw new StageOutcome('failed', `phases: source ${String(index)} has no url`);
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new StageOutcome('failed', `phases: source '${url}' is not a URL`);
    }
    if (parsed.protocol !== 'https:') {
      throw new StageOutcome('failed', `phases: source '${url}' must be https`);
    }
    const category = nonEmpty((entry as { category?: unknown }).category) ?? 'market';
    if (!CATEGORIES.has(category)) {
      throw new StageOutcome('failed', `phases: source '${url}' has unknown category '${category}'`);
    }
    sources.push({
      id: `src-${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
      category: category as SourceCategory,
      url,
      reliability: 0.5,
    });
  }
  const geography = Array.isArray(context.params.geography)
    ? context.params.geography.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return {
    brief: {
      goal,
      market,
      geography,
      timeframe: nonEmpty(context.params.timeframe) ?? '12m',
      budgetUsd:
        typeof context.params.budgetUsd === 'number' && Number.isFinite(context.params.budgetUsd)
          ? context.params.budgetUsd
          : 0,
    },
    sources,
  };
}

/**
 * The production phase path. One stage generates the complete Phase 1-8 result and freezes it; the
 * next persists it in one transaction. Splitting the two makes the expensive generation retryable and
 * the write idempotent by construction.
 */
export function createPhasePathHandlers(
  config: PhasePathConfig,
  ports: PhasePathPorts,
): Record<(typeof PHASE_STAGES)[number], StageHandler> {
  const store = new PhaseArtifactStore(config.artifactRoot);
  const fetcher = ports.fetcher ?? new PoliteFetcher(new HttpSourceFetcher());
  const wantsModel = config.modelAnalysis || config.modelPhaseAnalysts;
  if (wantsModel && ports.model === undefined) {
    throw new Error(
      config.modelPhaseAnalysts
        ? 'PHASE_MODEL_ANALYSTS=1 requires MODEL_* for the phase analysts'
        : 'PHASE_MODEL_ANALYSIS=1 requires MODEL_* for the phase analysts',
    );
  }
  const analysts =
    ports.model === undefined
      ? {}
      : {
          // Phase 1/2 keep their existing switch: `PHASE_MODEL_ANALYSIS`.
          ...(config.modelAnalysis
            ? {
                axisDeriver: modelSignalAxisDeriver(ports.model),
                conceptAnalyst: modelConceptAnalyst(ports.model),
              }
            : {}),
          // Phase 4-8 are opt-in behind `PHASE_MODEL_ANALYSTS`, so a worker that only wanted the
          // concept scores does not start paying for five more calls per run.
          ...(config.modelPhaseAnalysts
            ? {
                architectureAnalyst: modelArchitectureAnalyst(ports.model),
                implementationAnalyst: modelImplementationAnalyst(ports.model),
                verificationAnalyst: modelVerificationAnalyst(ports.model),
                operationsAnalyst: modelOperationsAnalyst(ports.model),
                growthAnalyst: modelGrowthAnalyst(ports.model),
              }
            : {}),
        };
  // Phase 1/2 need an analyst to have been asked for at all; with neither switch on, the `analysts`
  // bag is empty and `MasterPipeline` runs its deterministic baselines. With only
  // `PHASE_MODEL_ANALYSTS=1`, Phases 4-8 are analysed and 1-2 are not — `verified` stays false, and
  // the artifact records which slots were missing.

  return {
    phases: {
      async run(context: StageContext): Promise<{ detail: string }> {
        const { brief, sources } = parseRequest(context);
        for (const source of sources) {
          const decision = ports.policy.authorize({
            actor: config.actor,
            action: 'web_fetch',
            resource: source.url,
            context: {
              ...(context.productId === undefined ? {} : { productId: context.productId }),
              agent: config.actor,
            },
          });
          if (decision.result !== 'allow') {
            throw new StageOutcome(
              'failed',
              `phases: web_fetch refused for ${new URL(source.url).host} (${decision.reason})`,
            );
          }
        }
        let result: MasterResult;
        try {
          result = await new MasterPipeline(fetcher, analysts).run({ brief, sources });
        } catch (error) {
          throw new StageOutcome(
            'failed',
            `phases: the pipeline could not produce a product: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        store.write(context.runId, result);
        const counts = result.gate.perPhase;
        return {
          detail:
            `phases 1-8 generated for ${result.productId}: ` +
            `${String(result.gate.phasesCompleted)}/8 phases, templatesWellFormed=${String(result.gate.templatesWellFormed)}, ` +
            `verified=${String(result.gate.verified)}, perPhase=${JSON.stringify(counts)}` +
            // `verified` is only true with every analyst supplied *and* every gate passing over their
            // artifacts; naming what was missing makes a false flag readable rather than mysterious.
            (result.gate.analystsMissing.length === 0
              ? ''
              : `, analystsMissing=${result.gate.analystsMissing.join('+')}`),
        };
      },
    },
    'phases-persist': {
      async run(context: StageContext): Promise<{ detail: string }> {
        const result = store.read(context.runId);
        if (result === undefined) {
          throw new StageOutcome(
            'unresolved',
            `phases-persist: no generated artifact exists for run '${context.runId}'; nothing was written`,
          );
        }
        let report: PhasePersistReport;
        try {
          report = await persistMasterResult(ports.pool, context.runId, result);
        } catch (error) {
          throw new StageOutcome(
            'unresolved',
            `phases-persist: the transaction failed and was rolled back: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        return {
          detail:
            `phases 1-8 persisted for ${report.productId}: ` +
            Object.entries(report.rows)
              .map(([table, count]) => `${table}=${String(count)}`)
              .join(', '),
        };
      },
    },
  };
}
