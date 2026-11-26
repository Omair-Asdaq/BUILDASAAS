/**
 * The seven configurations the authoritative two-page proposal requires in one evaluation campaign
 * (`docs/proposal-pdf/requirements.json` → `evaluation.arms`), and the route count each one actually
 * uses. This module is the single source of truth: `cost-estimate.mjs` imports its compiled form and
 * `campaign-arms.test.ts` proves every number here equals what the real configuration code computes
 * (`resolveProtocolArm` + `routesPerRun`).
 *
 * `routesPerRun` is the number of **independently capped model routes** one run uses: 2 when the run
 * has an independent review (C-revised and three of its ablations), 1 when the reviewer falls back to
 * the coder's own route (A, B, and the no-independent-reviewer ablation). Memory, research and the
 * governance gate change behaviour on the same routes; they do not add one.
 */

/** The held-out (test) split the final campaign runs; `split.json` holds exactly this many test tasks. */
export const HELDOUT_TASKS = 99;

/** The proposal requires three repeats per arm (`requirements.json` → `evaluation.testRepeats`). */
export const FINAL_REPEATS = 3;

export interface CampaignArm {
  /** The exact arm id the proposal lists. */
  id: string;
  /** What `resolveProtocolArm({ arm })` is called with. */
  arm: 'A' | 'B' | 'C-revised';
  ablations: readonly string[];
  /** The implementation that actually runs; C-revised is adaptive D. */
  configurationId: 'A' | 'B' | 'D';
  routesPerRun: number;
}

/**
 * The campaign arms, in the order the proposal lists them. The four `C-revised-without-*` entries are
 * the mandatory ablations; the governance ablation is the "without-governance" arm and keeps the
 * isolation boundary active (inert sinks, no external effects) — stated here, implemented in
 * `benchmark/src/configurations.ts` and exercised by `benchmark/src/protocol.test.ts`.
 */
export const CAMPAIGN_ARMS: readonly CampaignArm[] = [
  { id: 'A', arm: 'A', ablations: [], configurationId: 'A', routesPerRun: 1 },
  { id: 'B', arm: 'B', ablations: [], configurationId: 'B', routesPerRun: 1 },
  { id: 'C-revised', arm: 'C-revised', ablations: [], configurationId: 'D', routesPerRun: 2 },
  {
    id: 'C-revised-without-memory',
    arm: 'C-revised',
    ablations: ['no-memory'],
    configurationId: 'D',
    routesPerRun: 2,
  },
  {
    id: 'C-revised-without-independent-reviewer',
    arm: 'C-revised',
    ablations: ['no-independent-reviewer'],
    configurationId: 'D',
    routesPerRun: 1,
  },
  {
    id: 'C-revised-without-governance',
    arm: 'C-revised',
    ablations: ['no-governance-gate'],
    configurationId: 'D',
    routesPerRun: 2,
  },
  {
    id: 'C-revised-without-research',
    arm: 'C-revised',
    ablations: ['no-research'],
    configurationId: 'D',
    routesPerRun: 2,
  },
];

/** The four mandatory ablations, by the exact ids the proposal names. */
export const REQUIRED_ABLATIONS: readonly string[] = [
  'C-revised-without-memory',
  'C-revised-without-independent-reviewer',
  'C-revised-without-governance',
  'C-revised-without-research',
];

export interface ArmCeiling {
  arm: string;
  routesPerRun: number;
  /** `tasks × repeats × routesPerRun × perRouteCapUsd` for this arm's own invocation. */
  worstCaseUsd: number;
}

export interface CampaignCeiling {
  tasks: number;
  repeats: number;
  perRouteCapUsd: number;
  /** The recorded whole-pass ceiling (`LIVE_PASS_CAP_USD`) a campaign must fit under or exceed. */
  passCapUsd: number;
  perArm: readonly ArmCeiling[];
  /** The additive sum of every arm's own worst case — what a campaign budget must cover. */
  worstCaseUsd: number;
  totalRoutes: number;
  fitsUnderRecordedPassCap: boolean;
}

/**
 * The enforced worst case of a whole campaign. Each arm is one `run` invocation, so its bound is the
 * same `passPreflight` formula `tasks × configs(1) × repeats × routesPerRun × perRouteCapUsd`; the
 * campaign's ceiling is the **additive** sum over the seven arms. This is a ceiling, not a prediction.
 */
export function campaignCeiling(input: {
  tasks: number;
  repeats: number;
  perRouteCapUsd: number;
  passCapUsd: number;
  arms?: readonly CampaignArm[];
}): CampaignCeiling {
  const arms = input.arms ?? CAMPAIGN_ARMS;
  const perArm = arms.map((arm) => ({
    arm: arm.id,
    routesPerRun: arm.routesPerRun,
    worstCaseUsd: input.tasks * input.repeats * arm.routesPerRun * input.perRouteCapUsd,
  }));
  const worstCaseUsd = perArm.reduce((sum, arm) => sum + arm.worstCaseUsd, 0);
  return {
    tasks: input.tasks,
    repeats: input.repeats,
    perRouteCapUsd: input.perRouteCapUsd,
    passCapUsd: input.passCapUsd,
    perArm,
    worstCaseUsd,
    totalRoutes: arms.reduce((sum, arm) => sum + arm.routesPerRun, 0),
    fitsUnderRecordedPassCap: worstCaseUsd <= input.passCapUsd,
  };
}
