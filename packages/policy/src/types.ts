import type { PolicyResult, TrustLabel } from '@buildasaas/shared-types';

/**
 * Blast radius of an action, defined once so policy decisions and the mesh cannot drift apart.
 * `live-system` means it changes something outside the build: a deploy, a migration, a secret.
 */
export type ActionClass = 'read-only' | 'write' | 'live-system';

export interface PolicyContext {
  productId?: string;
  agent?: string;
  /** Requested spend for this action, in USD. */
  spendUsd?: number;
  /** Estimated tokens for this action. */
  estimatedTokens?: number;
  /** Set only after a human has explicitly confirmed an irreversible action. */
  irreversibleConfirmed?: boolean;
  /**
   * Trust level of the input this action derives from. `untrusted` input can never drive a
   * live-system action — refusal rather than approval, because approval would ask a human to bless
   * content that cannot be trusted in the first place (R18–R20).
   */
  trustLabel?: TrustLabel;
  /** Reference to the provenance record for that input; recorded with the decision, not looked up. */
  provenanceId?: string;
}

export interface AuthorizeRequest {
  actor: string;
  action: string;
  resource: string;
  context?: PolicyContext;
}

export type KillSwitchScope = 'global' | 'product' | 'agent';

export interface KillSwitch {
  scope: KillSwitchScope;
  /** null for global scope. */
  scopeRef: string | null;
  enabled: boolean;
  reason: string;
}

/** Graded breakers so the system can self-throttle without a full stop. */
export interface CircuitBreakers {
  open?: boolean;
  humanOnly?: boolean;
  pauseSpend?: boolean;
  pauseDeploy?: boolean;
  reason?: string;
}

export interface BudgetPolicy {
  remainingUsd: number;
  remainingTokens: number;
  /** What to do when a request exceeds the remaining budget. Default `deny`. */
  overBudget?: Extract<PolicyResult, 'deny' | 'require_approval'>;
}

export interface PolicyConfig {
  /** Actions allowed without approval. Empty (the default) denies everything. */
  allowedActions?: string[];
  irreversibleActions?: string[];
  sensitiveActions?: string[];
  /** Actions that are safe to run even in human-only mode. */
  readOnlyActions?: string[];
  spendActions?: string[];
  deployActions?: string[];
  budget?: BudgetPolicy;
  killSwitches?: KillSwitch[];
  breakers?: CircuitBreakers;
}
