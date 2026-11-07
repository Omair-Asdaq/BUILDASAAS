import type { RunKind } from '@buildasaas/shared-types';

/**
 * The stage sequence for each run kind. This is data, not logic: the orchestrator plans from it and
 * the control path (dispatch → independent review → gate) is unchanged.
 *
 * These names are **aspirational**, not a registry of wired handlers: most name no handler anywhere in
 * the repository. The one run kind whose stages are actually implemented is `build`, whose handler
 * registry is the agent path's `plan`/`code`/`test`/`review` (see `@buildasaas/runtime`'s
 * `AGENT_PATH_STAGE_SPECS`); the rest are a roadmap and a caller must not assume a handler exists for
 * them — a missing handler fails loudly rather than being skipped.
 */
export const STAGE_SEQUENCES: Record<RunKind, readonly string[]> = {
  research: ['scope', 'discover', 'collect', 'normalize', 'score'],
  concept: ['generate', 'score', 'rank'],
  spec: ['requirements', 'journeys', 'pricing'],
  arch: ['components', 'apis', 'data', 'ui', 'infra'],
  build: ['scaffold', 'implement', 'test', 'document'],
  verify: ['unit', 'acceptance', 'integration', 'security'],
  release: ['package', 'canary', 'promote'],
  operate: ['observe', 'triage', 'remediate'],
  improve: ['analyse', 'propose', 'experiment'],
  portfolio: ['review', 'rebalance'],
  // Wired end to end: the research path (RESEARCH_PATH=1), then the agent path (AGENT_PATH_ROOT)
  // building the scope an operator approved at `specify`.
  product: [
    'scope',
    'discover',
    'collect',
    'normalize',
    'score',
    'specify',
    'plan',
    'code',
    'test',
    'review',
  ],
};

/**
 * Returns the stage sequence for a run kind. An unconfigured (or empty) sequence is a programming
 * error and fails loudly rather than running a silent no-op.
 */
export function plannedStages(kind: RunKind): string[] {
  const stages = STAGE_SEQUENCES[kind];
  if (stages === undefined || stages.length === 0) {
    throw new Error(`no stage sequence configured for run kind '${kind}'`);
  }
  return [...stages];
}
