import type { AgentContract } from '@buildasaas/shared-types';

import type { ToolDefinition } from './types.js';

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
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

/** Rule of Two: at most two of untrusted input, sensitive access, external state change. */
export function canProcessUntrusted(contract: AgentContract): boolean {
  return contract.trustInput === 'untrusted' && !contract.policyScope.allowedActions.includes('deploy');
}
