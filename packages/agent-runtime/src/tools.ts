import type { AgentContract } from '@buildasaas/shared-types';

import { PRIVILEGED_CAPABILITIES } from './mesh.js';
import type { ToolDefinition } from './types.js';

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    const existing = this.tools.get(tool.name);
    if (existing !== undefined && existing.descriptionHash !== tool.descriptionHash) {
      // Anti rug-pull: a tool's description is what a human approved. A silent overwrite under the
      // same name would swap the approved description for a different one without review, so a
      // changed hash is refused rather than accepted.
      throw new Error(
        `tool: '${tool.name}' is already registered with a different description; re-approval required`,
      );
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }
}

/** Effective tools for a child agent: intersection with the parent's, never the union. */
export function effectiveTools(parent: AgentContract, child: AgentContract): string[] {
  return child.tools.filter((tool) => parent.tools.includes(tool));
}

/**
 * Rule of Two: at most two of untrusted input, sensitive access, external state change. An agent
 * that may take untrusted input is disqualified if it holds *any* privileged capability — not just
 * `deploy` — so the check reuses the one source of truth rather than an ad-hoc string.
 */
export function canProcessUntrusted(contract: AgentContract): boolean {
  return (
    contract.trustInput === 'untrusted' &&
    !contract.policyScope.allowedActions.some((action) => PRIVILEGED_CAPABILITIES.includes(action))
  );
}
