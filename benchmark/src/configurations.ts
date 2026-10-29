import {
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

/** The three baselines. Ablations are defined against C, so A and B carry none. */
const A: Omit<ResolvedConfiguration, 'ablations' | 'log'> = {
  id: 'A',
  label: 'A - single agent',
  agents: 'single',
  verification: 'none',
  memory: false,
  lessons: false,
  independentReviewer: false,
  governanceGate: false,
  qa: false,
  decompose: false,
  rulesGuard: false,
  qaView: 'names',
  qaTriage: false,
  catchAllFilter: false,
  context: 'fixed',
};

const C: Omit<ResolvedConfiguration, 'ablations' | 'log'> = {
  id: 'C',
  label: 'C - the full system',
  agents: 'mesh',
  verification: 'full',
  memory: true,
  lessons: true,
  independentReviewer: true,
  governanceGate: true,
  qa: true,
  decompose: true,
  rulesGuard: true,
  qaView: 'names',
  qaTriage: true,
  catchAllFilter: true,
  context: 'selected',
};

const BASELINES: Readonly<Record<ConfigurationId, Omit<ResolvedConfiguration, 'ablations' | 'log'>>> = {
  A,
  B: { ...A, id: 'B', label: 'B - single agent plus test execution', verification: 'test-execution' },
  C,
  // The large-repo set's context arms: the base configuration with the whole repository in the prompt.
  'A-full': { ...A, id: 'A-full', label: 'A-full - single agent, whole repository', context: 'full' },
  'C-full': { ...C, id: 'C-full', label: 'C-full - the full system, whole repository (no selection)', context: 'full' },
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
  return (
    `configuration ${config.id}: ${config.agents} agents, verification ${config.verification}, ` +
    `memory ${config.memory ? 'on' : 'off'}, independent reviewer ${config.independentReviewer ? 'on' : 'off'}, ` +
    `governance gate ${config.governanceGate ? 'on' : 'off'}, QA ${config.qa ? 'on' : 'off'}, context ${config.context}` +
    (config.verification === 'full'
      ? `, decomposition ${config.decompose ? 'on' : 'off'}, rules guard ${config.rulesGuard ? 'on' : 'off'}, ` +
        `QA shown as ${config.qaView}, QA triage ${config.qaTriage ? 'on' : 'off'}, ` +
        `catch-all filter ${config.catchAllFilter ? 'on' : 'off'}`
      : '')
  );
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
    if (id !== 'C' && id !== 'C-full') {
      throw new ConfigurationError(`"${ablation}" is an ablation of configuration C, not of ${id}`);
    }
  }
  const ablations = [...new Set(requested as AblationId[])].sort();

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
    if (ablation === 'no-decompose') {
      resolved.decompose = false;
      log.push('ablation applied: no-decompose (the planner writes prose; the coder makes the change in one reply)');
    }
    if (ablation === 'no-rules-guard') {
      resolved.rulesGuard = false;
      log.push("ablation applied: no-rules-guard (nothing of the brief is declined before planning)");
    }
    if (ablation === 'qa-file') {
      resolved.qaView = 'file';
      log.push("ablation applied: qa-file (the coder is shown the whole QA file, not its test names)");
    }
    if (ablation === 'no-qa-triage') {
      resolved.qaTriage = false;
      log.push('ablation applied: no-qa-triage (every QA failure counts, even one the unchanged code shares)');
    }
    if (ablation === 'no-catch-all-filter') {
      resolved.catchAllFilter = false;
      log.push('ablation applied: no-catch-all-filter (a block quoting only a catch-all sentence still blocks)');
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
