export type ApprovalOutcome = 'approved' | 'denied' | 'edited' | 'escalated';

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
