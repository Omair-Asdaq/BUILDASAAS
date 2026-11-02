import type { Provenance, TrustLabel } from '@buildasaas/shared-types';

/** Every participant in the mesh. Producers and adversarial reviewers are distinct roles. */
export type AgentRole =
  | 'orchestrator'
  | 'product'
  | 'research'
  | 'analyst'
  | 'architect'
  | 'backend'
  | 'frontend'
  | 'database'
  | 'devops'
  | 'qa'
  | 'security'
  | 'critic'
  | 'red-team';

export type ModelTier = 'L' | 'M' | 'S';

/**
 * The policy action/resource a capability performs.
 *
 * Declared on the **card**, because the card is the declaration the mesh can hold: the label a
 * dispatch request carries is a claim, and a claim that disagrees with the card is refused before any
 * agent runs. It mirrors `StageHandler.requiredAuthorization` on the executor's local handler
 * boundary — the trusted registration says what the work really is, and the request cannot rename it.
 */
export interface PolicyBinding {
  action: string;
  resource: string;
}

/** A discoverable capability with typed input/output contracts (A2A "agent card" style). */
export interface AgentSkill {
  id: string;
  description: string;
  inputSchema: string;
  outputSchema: string;
  /**
   * The policy action/resource this skill performs. **Optional in the type** so a card written before
   * this existed still compiles; a dispatch through a skill that declares none is refused by the mesh
   * (and by `RunExecutor` before the effect claim), so an absent binding is a refusal rather than a
   * silent bypass.
   */
  authorization?: PolicyBinding;
}

export interface AgentCard {
  id: string;
  role: AgentRole;
  displayName: string;
  capabilities: string[];
  skills: AgentSkill[];
  tools: string[];
  tier: ModelTier;
  /** Rule of Two: may this agent process untrusted input? */
  trustInput: TrustLabel;
  /** Roles this agent is permitted to review (reviewers are independent of producers). */
  reviewsRoles: AgentRole[];
  modelFamily: string;
  /** Signed cards are required for cross-boundary peers (forgery defense). */
  signed: boolean;
}

/** A2A-style task lifecycle. Terminal states never restart; refinements get a new task id. */
export type TaskState =
  | 'submitted'
  | 'working'
  | 'input-required'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'canceled';

export interface Artifact {
  id: string;
  taskId: string;
  kind: string;
  content: unknown;
  /** Trust label propagates with the artifact across every handoff. */
  trustLabel: TrustLabel;
  /**
   * Where this artifact came from and what taint it carries. The label alone said *how* to treat it;
   * provenance says *why*, and is the thing an authorization decision can be argued from (R18–R20).
   */
  provenance: Provenance;
}

export interface MeshTask<TPayload = unknown> {
  id: string;
  /** Groups related tasks across agents (A2A `contextId`). */
  contextId: string;
  from: string;
  to: string;
  skillId: string;
  payload: TPayload;
  trustLabel: TrustLabel;
  state: TaskState;
  artifacts: Artifact[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ToolDefinition {
  name: string;
  /** Hash of the tool description; a change requires human re-approval (anti rug-pull). */
  descriptionHash: string;
}
