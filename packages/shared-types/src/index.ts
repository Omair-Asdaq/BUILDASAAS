/** Domain types shared across the builder. Mirrors `docs/DATA-MODEL.md`. */

export type ModelTier = 'L' | 'M' | 'S';

export type RunKind =
  | 'research'
  | 'concept'
  | 'spec'
  | 'arch'
  | 'build'
  | 'verify'
  | 'release'
  | 'operate'
  | 'improve'
  | 'portfolio'
  /** Research → an approved scope → a build of exactly that scope, in one run. */
  | 'product';

export type RunStatus =
  | 'pending'
  | 'running'
  | 'blocked_on_approval'
  | 'succeeded'
  | 'failed'
  /** The outcome is unknown — an effect may or may not have been applied. Not a failure. */
  | 'unresolved'
  | 'canceled';

export interface Run {
  id: string;
  productId: string | null;
  kind: RunKind;
  status: RunStatus;
  parentRunId: string | null;
  budgetId: string;
  startedAt: string;
  endedAt: string | null;
  traceId: string;
}

export interface Stage {
  id: string;
  runId: string;
  /** Matches the ROADMAP key, e.g. `1.5`, `4.11`. */
  key: string;
  status: RunStatus;
}

/** Trust label propagated across agent handoffs (Rule of Two). See `docs/ARCHITECTURE-IMPROVEMENTS.md` §2. */
export type TrustLabel = 'trusted' | 'untrusted';

export interface Provenance {
  id: string;
  artifactId: string;
  sourceKind: string;
  sourceUrl: string | null;
  ingestedAt: string;
  taint: TrustLabel;
}

export type JsonSchema = Record<string, unknown>;

export interface PolicyScope {
  maxSpendPerRun: number;
  maxTokensPerRun: number;
  allowedActions: string[];
  requiresApproval: string[];
}

/** A capability contract: what an agent may do, and how it is versioned. */
export interface AgentContract {
  name: string;
  tier: ModelTier;
  tools: string[];
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  promptVersion: string;
  modelVersion: string;
  trustInput: TrustLabel;
  emitsProvenance: boolean;
  policyScope: PolicyScope;
}

export type PolicyResult = 'allow' | 'deny' | 'require_approval';

export interface PolicyDecision {
  result: PolicyResult;
  reason: string;
  at: string;
}

/** A persisted `policy_decision` row (`docs/DATA-MODEL.md` §8). */
export interface PolicyDecisionRecord {
  id: string;
  actor: string;
  action: string;
  resource: string;
  result: PolicyResult;
  reason: string;
  context: Record<string, unknown> | null;
  at: string;
  /**
   * The hash of the policy that decided (`PolicyEngine.policyHash`): which rules a decision was made
   * under. Absent on a decision recorded before decisions carried it.
   */
  policyHash?: string;
}

export const MODEL_TIERS: readonly ModelTier[] = ['L', 'M', 'S'];

export function isTrusted(label: TrustLabel): boolean {
  return label === 'trusted';
}
