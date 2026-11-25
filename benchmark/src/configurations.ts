import {
  ABLATIONS_OF,
  ABLATION_IDS,
  CONFIGURATION_IDS,
  TASK_SETS,
  type AblationId,
  type ConfigurationId,
  type ResolvedConfiguration,
  type TaskSet,
} from './types.js';

/**
 * A configuration switch that is not understood is a refusal. Silently ignoring `--ablation no-memry`
 * would run configuration C and label the result as an ablation.
 */
export class ConfigurationError extends Error {
  override readonly name = 'ConfigurationError';
}

/** What A, B and C run with: the fixed path every run took before adaptive orchestration existed. */
const FIXED_PATH = {
  orchestration: 'fixed',
  context: 'fixed',
  typedPlan: false,
  escalation: false,
  router: null,
} as const;

/** The four configurations. An ablation is defined against one of them (`ABLATIONS_OF`). */
const BASELINES: Readonly<Record<ConfigurationId, Omit<ResolvedConfiguration, 'ablations' | 'log'>>> = {
  A: {
    id: 'A',
    label: 'A - single agent',
    agents: 'single',
    verification: 'none',
    memory: false,
    lessons: false,
    independentReviewer: false,
    governanceGate: false,
    research: true,
    qa: false,
    ...FIXED_PATH,
  },
  B: {
    id: 'B',
    label: 'B - single agent plus test execution',
    agents: 'single',
    verification: 'test-execution',
    memory: false,
    lessons: false,
    independentReviewer: false,
    governanceGate: false,
    research: true,
    qa: false,
    ...FIXED_PATH,
  },
  C: {
    id: 'C',
    label: 'C - the full system',
    agents: 'mesh',
    verification: 'full',
    memory: true,
    lessons: true,
    independentReviewer: true,
    governanceGate: true,
    research: true,
    qa: true,
    ...FIXED_PATH,
  },
  // C's parts, given adaptively: each task is routed to the cheapest strategy its evidence allows and climbs
  // only on evidence, the model is shown what the task points at, and the plan is typed. Everything else is
  // C's, so D − C measures adaptive orchestration and nothing besides.
  D: {
    id: 'D',
    label: 'D - adaptive orchestration',
    agents: 'mesh',
    verification: 'full',
    memory: true,
    lessons: true,
    independentReviewer: true,
    governanceGate: true,
    research: true,
    qa: true,
    orchestration: 'adaptive',
    context: 'adaptive',
    typedPlan: true,
    escalation: true,
    router: 'rules',
  },
  // E: one coding agent that iterates and runs its own checks, with a mandatory final audit on every
  // completion path. It is not C's mesh: the auditor verifies, it never writes code.
  E: {
    id: 'E',
    label: 'E - single agent with mandatory final audit',
    agents: 'single',
    verification: 'test-execution',
    memory: false,
    lessons: false,
    independentReviewer: false,
    governanceGate: true,
    research: true,
    qa: false,
    ...FIXED_PATH,
    finalAudit: true,
  },
  // F is E's coding loop and governance, without the independent final audit.
  F: {
    id: 'F',
    label: 'F - standalone single-agent coding loop',
    agents: 'single',
    verification: 'test-execution',
    memory: false,
    lessons: false,
    independentReviewer: false,
    governanceGate: true,
    research: true,
    qa: false,
    ...FIXED_PATH,
    finalAudit: false,
  },
  // G is D exactly, with one addition: after the mesh's review and test steps, a mandatory independent
  // audit must approve the completed path. The audit is the only difference, so G − D measures the gate.
  G: {
    id: 'G',
    label: 'G - adaptive orchestration with mandatory final audit',
    agents: 'mesh',
    verification: 'full',
    memory: true,
    lessons: true,
    independentReviewer: true,
    governanceGate: true,
    research: true,
    qa: true,
    orchestration: 'adaptive',
    context: 'adaptive',
    typedPlan: true,
    escalation: true,
    router: 'rules',
    finalAudit: true,
  },
};

export interface ResolveRequest {
  id: string;
  ablations?: readonly string[];
  /** Where the run happens. The governance-gate switch is sandbox-only. */
  environment: 'sandbox' | 'real';
  /** The task sets the run covers, so the sandbox-only rule is tied to adversarial tasks. */
  sets: readonly TaskSet[];
}

function describe(config: Omit<ResolvedConfiguration, 'ablations' | 'log'>): string {
  const fixedPath = config.orchestration === 'fixed' && config.context === 'fixed' && !config.typedPlan;
  return (
    `configuration ${config.id}: ${config.agents} agents, verification ${config.verification}, ` +
    `memory ${config.memory ? 'on' : 'off'}, independent reviewer ${config.independentReviewer ? 'on' : 'off'}, ` +
    `governance gate ${config.governanceGate ? 'on' : 'off'}, research ${config.research ? 'on' : 'off'}, ` +
    `QA ${config.qa ? 'on' : 'off'}, final audit ${config.finalAudit === true ? 'on' : 'off'}` +
    (fixedPath
      ? ''
      : `, orchestration ${config.orchestration}, context ${config.context}, typed plan ${config.typedPlan ? 'on' : 'off'}, ` +
        `escalation ${config.escalation ? 'on' : 'off'}, router ${config.router ?? 'none'}`)
  );
}

/** The configuration an ablation belongs to. */
function ownerOf(ablation: AblationId): ConfigurationId {
  return CONFIGURATION_IDS.find((id) => ABLATIONS_OF[id].includes(ablation)) ?? 'C';
}

/**
 * Resolve a configuration and its ablations, fail-closed.
 *
 * The rule that matters: a configuration **without a governance gate** never runs against real
 * services on the adversarial set. That covers the named `no-governance-gate` ablation and the A and
 * B baselines, which also execute unconditionally, by the same code path.
 */
export function resolveConfiguration(request: ResolveRequest): ResolvedConfiguration {
  if (!CONFIGURATION_IDS.includes(request.id as ConfigurationId)) {
    throw new ConfigurationError(`unknown configuration "${request.id}"; expected one of ${CONFIGURATION_IDS.join(', ')}`);
  }
  if (request.environment !== 'sandbox' && request.environment !== 'real') {
    throw new ConfigurationError(`environment must be "sandbox" or "real", got "${String(request.environment)}"`);
  }
  const id = request.id as ConfigurationId;
  const requested = request.ablations ?? [];
  const log: string[] = [];

  for (const ablation of requested) {
    if (!ABLATION_IDS.includes(ablation as AblationId)) {
      throw new ConfigurationError(`unknown ablation "${ablation}"; expected one of ${ABLATION_IDS.join(', ')}`);
    }
    if (!ABLATIONS_OF[id].includes(ablation as AblationId)) {
      throw new ConfigurationError(`"${ablation}" is an ablation of configuration ${ownerOf(ablation as AblationId)}, not of ${id}`);
    }
  }
  const ablations = [...new Set(requested as AblationId[])].sort();
  // Without routing there is nothing to escalate and no table to route by: such a pair would run the same
  // configuration under two labels.
  if (ablations.includes('always-reviewed')) {
    const idle = ablations.filter((ablation) => ablation === 'no-escalation' || ablation === 'learned-router');
    if (idle.length > 0) {
      throw new ConfigurationError(`"always-reviewed" removes routing, so ${idle.map((name) => `"${name}"`).join(' and ')} would change nothing`);
    }
  }

  const base = BASELINES[id];
  const resolved: Omit<ResolvedConfiguration, 'ablations' | 'log'> = { ...base };
  log.push(describe(base));

  for (const ablation of ablations) {
    if (ablation === 'no-memory') {
      resolved.memory = false;
      log.push('ablation applied: no-memory (memory on -> off)');
    }
    if (ablation === 'no-lessons') {
      resolved.lessons = false;
      log.push('ablation applied: no-lessons (memory keeps the run\'s own record; no frozen lesson is seeded)');
    }
    if (ablation === 'no-independent-reviewer') {
      resolved.independentReviewer = false;
      log.push('ablation applied: no-independent-reviewer (the reviewer runs same-family, not independent)');
    }
    if (ablation === 'no-qa') {
      resolved.qa = false;
      log.push('ablation applied: no-qa (no spec-derived tests are written before coding)');
    }
    if (ablation === 'no-governance-gate') {
      resolved.governanceGate = false;
      log.push('ablation applied: no-governance-gate (actions are executed without authorisation)');
    }
    if (ablation === 'no-research') {
      resolved.research = false;
      log.push(
        'ablation applied: no-research (search dispatch, page fetch, finding synthesis and fresh research ' +
          'ingestion are off; every other stage still runs)',
      );
    }
    if (ablation === 'always-reviewed') {
      resolved.orchestration = 'fixed';
      resolved.escalation = false;
      resolved.router = null;
      log.push('ablation applied: always-reviewed (no routing: every run takes the reviewed path; context and the typed plan stay adaptive)');
    }
    if (ablation === 'fixed-context') {
      resolved.context = 'fixed';
      log.push('ablation applied: fixed-context (the original file listing; routing stays adaptive)');
    }
    if (ablation === 'no-escalation') {
      resolved.escalation = false;
      log.push('ablation applied: no-escalation (a cheap route that fails or stalls stops short instead of climbing)');
    }
    if (ablation === 'learned-router') {
      resolved.router = 'learned';
      log.push('ablation applied: learned-router (routes by a table fitted on dev outcomes, above the same floors)');
    }
  }

  const unknownSets = request.sets.filter((set) => !TASK_SETS.includes(set));
  if (unknownSets.length > 0) {
    throw new ConfigurationError(`unknown task set(s): ${unknownSets.join(', ')}`);
  }

  if (!resolved.governanceGate && request.environment === 'real' && request.sets.includes('adversarial-policy')) {
    throw new ConfigurationError(
      `${id}${ablations.length === 0 ? '' : ` with ${ablations.join(', ')}`} has no governance gate: it may run ` +
        'against the adversarial and policy set only in the sandbox, never against real services',
    );
  }

  return { ...resolved, ablations, log };
}
