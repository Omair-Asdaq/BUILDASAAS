/**
 * `revise` asks the agent to re-plan with the human's feedback; `edit-plan` replaces the plan with the
 * human's own text. `edited` is the outcome actually stored for an `edit-plan` decision — it predates
 * this option and the governance counters already read it — so `edit-plan` itself is recorded in the
 * audit payload rather than in the column.
 */
export type ApprovalOutcome = 'approved' | 'denied' | 'edited' | 'escalated' | 'revise' | 'edit-plan';

export interface RaiseApprovalInput {
  runId: string;
  stageId: string;
  gateKey: string;
  /**
   * The exact low-level operations a human is approving (command string, HTTP request,
   * migration DDL, diff) — never a natural-language summary (Lies-in-the-Loop defense).
   */
  operations: string[];
  requiredRoles?: string[];
  artifacts?: Record<string, unknown>;
  evidence?: string[];
  dissent?: string[];
  timeoutMs?: number;
}

export interface ApprovalRequest {
  id: string;
  runId: string;
  stageId: string;
  gateKey: string;
  operations: string[];
  requiredRoles: string[];
  artifacts: Record<string, unknown>;
  evidence: string[];
  dissent: string[];
  raisedAt: number;
  timeoutMs: number;
}

export interface DecideInput {
  actor: string;
  outcome: Exclude<ApprovalOutcome, 'escalated'>;
  rationale: string;
}

/**
 * Resolves the roles an actor actually holds. The role is **never** taken from the request —
 * a caller must not be able to declare its own authority.
 */
export type RoleResolver = (actor: string) => string[];

/** A persisted `approval` row (`docs/DATA-MODEL.md` §8). */
export interface ApprovalRecord {
  id: string;
  runId: string;
  stageId: string;
  gateKey: string;
  operations: string[];
  requiredRoles: string[];
  raisedAt: number;
  decidedAt: number | null;
  outcome: ApprovalOutcome | null;
  actor: string | null;
  role: string | null;
  rationale: string | null;
  latencyMs: number | null;
  /**
   * A `revise` decision's instruction, and an `edit-plan` decision's plan. Both are carried only by the
   * single-record read: they can be long, and nothing that lists approvals shows them. Absent means the
   * row was not read with them, which is not the same as a decision that carried neither.
   */
  feedback?: string | null;
  planText?: string | null;
}

export interface ApprovalResult {
  request: ApprovalRequest;
  record: ApprovalRecord;
}

export interface ApprovalStats {
  decided: number;
  overrides: number;
  overrideRate: number;
  averageLatencyMs: number;
}
