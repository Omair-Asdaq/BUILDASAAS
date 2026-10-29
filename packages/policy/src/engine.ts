import { randomUUID } from 'node:crypto';

import type { PolicyDecision, PolicyResult } from '@buildasaas/shared-types';

import type { DecisionSink } from './sink.js';
import type {
  ActionClass,
  ApprovalThreshold,
  AuthorizeRequest,
  BudgetPolicy,
  CircuitBreakers,
  KillSwitch,
  PolicyConfig,
} from './types.js';

const DEFAULTS = {
  allowedActions: [] as string[],
  irreversibleActions: [
    'deploy',
    'release',
    'rollback',
    'migration',
    'git_push',
    'delete',
    'drop',
    'wipe',
    'use_secret',
    'rotate_secret',
  ],
  sensitiveActions: ['use_secret', 'access_pii'],
  readOnlyActions: ['read'],
  spendActions: ['model_call', 'spend', 'sandbox_exec'],
  // 'rollback' belongs here for the same reason 'deploy' does: it changes a live environment, so it must
  // be refused when its input is untrusted and require confirmation like the rest of the set.
  deployActions: ['deploy', 'release', 'rollback', 'migration', 'git_push'],
};

/** Blast radius in order, so a threshold gates its own class and every wider one. */
const BLAST_RANK: Readonly<Record<ActionClass, number>> = {
  'read-only': 0,
  write: 1,
  'live-system': 2,
};

export interface PolicyEngineOptions extends PolicyConfig {
  sink?: DecisionSink;
  now?: () => string;
  /**
   * Switches set at runtime (the operator console writes them to the `kill_switch` table), consulted
   * on **every** decision alongside the static `killSwitches`. Without it a switch engaged from the
   * console never reached the run path: the engine held only the snapshot it was built with.
   */
  liveKillSwitches?: () => readonly KillSwitch[];
}

/**
 * Deny-by-default authority (`docs/POLICY-AND-GOVERNANCE.md`). Decision order follows the
 * policy-decision diagram: kill switch → circuit breakers → allowlist → budget →
 * irreversible/sensitive guards → allow.
 */
export class PolicyEngine {
  private readonly allowed: Set<string>;
  private readonly irreversible: Set<string>;
  private readonly sensitive: Set<string>;
  private readonly readOnly: Set<string>;
  private readonly spend: Set<string>;
  private readonly deploy: Set<string>;
  private readonly killSwitches: readonly KillSwitch[];
  private readonly liveKillSwitches: (() => readonly KillSwitch[]) | undefined;
  private readonly breakers: CircuitBreakers | undefined;
  private readonly budget: BudgetPolicy | undefined;
  private readonly threshold: ApprovalThreshold | undefined;
  private readonly sink: DecisionSink | undefined;
  private readonly now: () => string;

  constructor(options: PolicyEngineOptions = {}) {
    this.allowed = new Set(options.allowedActions ?? DEFAULTS.allowedActions);
    this.irreversible = new Set(options.irreversibleActions ?? DEFAULTS.irreversibleActions);
    this.sensitive = new Set(options.sensitiveActions ?? DEFAULTS.sensitiveActions);
    this.readOnly = new Set(options.readOnlyActions ?? DEFAULTS.readOnlyActions);
    this.spend = new Set(options.spendActions ?? DEFAULTS.spendActions);
    this.deploy = new Set(options.deployActions ?? DEFAULTS.deployActions);
    // Snapshot EVERY input at construction. Holding the caller's objects by reference let a caller
    // mutate killSwitches/breakers/budget after build and change a later decision — authority must
    // be immutable once the engine exists.
    this.killSwitches = (options.killSwitches ?? []).map((entry) => ({ ...entry }));
    this.breakers = options.breakers === undefined ? undefined : { ...options.breakers };
    this.budget = options.budget === undefined ? undefined : { ...options.budget };
    this.threshold = options.approvalThreshold;
    this.sink = options.sink;
    this.liveKillSwitches = options.liveKillSwitches;
    this.now = options.now ?? ((): string => new Date().toISOString());
  }

  authorize(request: AuthorizeRequest): PolicyDecision {
    const at = this.now();
    const { result, reason } = this.decide(request);
    const decision: PolicyDecision = { result, reason, at };
    this.sink?.record({
      id: randomUUID(),
      actor: request.actor,
      action: request.action,
      resource: request.resource,
      result,
      reason,
      context: request.context === undefined ? null : { ...request.context },
      at,
    });
    return decision;
  }

  /**
   * The action's blast radius, from the same sets the decision already uses. One definition, so a
   * rule keyed on "live-system" and the `deploy`/`irreversible` guards cannot disagree.
   */
  classify(action: string): ActionClass {
    if (this.readOnly.has(action)) {
      return 'read-only';
    }
    if (this.deploy.has(action) || this.irreversible.has(action)) {
      return 'live-system';
    }
    return 'write';
  }

  private decide(request: AuthorizeRequest): { result: PolicyResult; reason: string } {
    const killSwitch = this.matchKillSwitch(request);
    if (killSwitch !== undefined) {
      const ref = killSwitch.scopeRef === null ? '' : `:${killSwitch.scopeRef}`;
      return {
        result: 'deny',
        reason: `kill switch (${killSwitch.scope}${ref}) enabled: ${killSwitch.reason}`,
      };
    }

    // R18-R20: a live-system action requires trust that was **substantiated**, so anything other than
    // a trusted label — including no label at all — is untrusted. The previous rule refused only an
    // explicit `untrusted`, which made an absent label a grant and the control only as good as
    // remembering to set it. Deliberately *before* the breakers: a `humanOnly` breaker would otherwise
    // downgrade this refusal into an approval.
    if (
      this.classify(request.action) === 'live-system' &&
      request.context?.trustLabel !== 'trusted'
    ) {
      return {
        result: 'deny',
        reason: `live-system action '${request.action}' refused: the input it derives from is untrusted (no substantiated trust)`,
      };
    }

    const breaker = this.breakerDecision(request);
    if (breaker !== undefined) {
      return breaker;
    }

    if (!this.allowed.has(request.action)) {
      return {
        result: 'deny',
        reason: `deny-by-default: action '${request.action}' is not allowed`,
      };
    }

    const budget = this.budgetDecision(request);
    if (budget !== undefined) {
      return budget;
    }

    // Every gate below asks for a human, and is applied after every deny (kill switch, trust, the
    // open/pause breakers, the allowlist, the budget): it can turn an otherwise-allowed action into an
    // approval, and a recorded approval satisfies it, but nothing here downgrades a refusal into
    // something one approval would unlock.
    const gate = this.approvalGate(request);
    if (gate === undefined) {
      return { result: 'allow', reason: `action '${request.action}' allowed` };
    }
    if (request.context?.approved === true) {
      return {
        result: 'allow',
        reason: `action '${request.action}' allowed: a recorded approval covers it (${gate})`,
      };
    }
    return { result: 'require_approval', reason: gate };
  }

  /** Why an allowed action still needs a human, or `undefined` when it does not. */
  private approvalGate(request: AuthorizeRequest): string | undefined {
    if (this.breakers?.humanOnly === true && !this.readOnly.has(request.action)) {
      const suffix = this.breakers.reason === undefined ? '' : `: ${this.breakers.reason}`;
      return `human-only mode${suffix}`;
    }
    if (this.irreversible.has(request.action) && request.context?.irreversibleConfirmed !== true) {
      return `irreversible action '${request.action}' requires confirmation`;
    }
    if (this.sensitive.has(request.action)) {
      return `sensitive action '${request.action}' requires approval`;
    }
    const actionClass = this.classify(request.action);
    if (this.threshold !== undefined && BLAST_RANK[actionClass] >= BLAST_RANK[this.threshold]) {
      return `${actionClass} action '${request.action}' is at or above the approval threshold (${this.threshold})`;
    }
    return undefined;
  }

  private matchKillSwitch(request: AuthorizeRequest): KillSwitch | undefined {
    const switches = [...this.killSwitches, ...(this.liveKillSwitches?.() ?? [])];
    const productId = request.context?.productId;
    const agent = request.context?.agent ?? request.actor;
    return switches.find((entry) => {
      if (!entry.enabled) {
        return false;
      }
      if (entry.scope === 'global') {
        return true;
      }
      if (entry.scope === 'product') {
        return entry.scopeRef !== null && entry.scopeRef === productId;
      }
      return entry.scopeRef !== null && entry.scopeRef === agent;
    });
  }

  private breakerDecision(
    request: AuthorizeRequest,
  ): { result: PolicyResult; reason: string } | undefined {
    const breakers = this.breakers;
    if (breakers === undefined) {
      return undefined;
    }
    const suffix = breakers.reason === undefined ? '' : `: ${breakers.reason}`;
    if (breakers.open === true) {
      return { result: 'deny', reason: `circuit breaker open${suffix}` };
    }
    if (breakers.pauseSpend === true && this.spend.has(request.action)) {
      return { result: 'deny', reason: `spend paused${suffix}` };
    }
    if (breakers.pauseDeploy === true && this.deploy.has(request.action)) {
      return { result: 'deny', reason: `deploys paused${suffix}` };
    }
    return undefined;
  }

  private budgetDecision(
    request: AuthorizeRequest,
  ): { result: PolicyResult; reason: string } | undefined {
    const budget = this.budget;
    if (budget === undefined) {
      return undefined;
    }
    const spendUsd = request.context?.spendUsd ?? 0;
    const tokens = request.context?.estimatedTokens ?? 0;
    // A non-finite or negative number would make the comparison silently false and let an
    // over-budget action through — treat malformed budget context as a denial.
    if (!Number.isFinite(spendUsd) || spendUsd < 0 || !Number.isFinite(tokens) || tokens < 0) {
      return { result: 'deny', reason: 'invalid budget context (non-finite or negative)' };
    }
    if (spendUsd > budget.remainingUsd || tokens > budget.remainingTokens) {
      return {
        result: budget.overBudget ?? 'deny',
        reason: `budget exceeded (spend ${spendUsd}/${budget.remainingUsd} USD, tokens ${tokens}/${budget.remainingTokens})`,
      };
    }
    return undefined;
  }
}
