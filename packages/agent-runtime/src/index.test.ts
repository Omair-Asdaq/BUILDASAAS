import { describe, expect, it } from 'vitest';
import { ToolRegistry, effectiveTools } from './index.js';
import type { AgentContract } from '@buildasaas/shared-types';

function contract(name: string, tools: string[]): AgentContract {
  return {
    name,
    tier: 'M',
    tools,
    inputSchema: {},
    outputSchema: {},
    promptVersion: 'v1',
    modelVersion: 'test',
    trustInput: 'trusted',
    emitsProvenance: true,
    policyScope: {
      maxSpendPerRun: 0,
      maxTokensPerRun: 0,
      allowedActions: [],
      requiresApproval: [],
    },
  };
}

describe('agent-runtime', () => {
  it('registers tools', () => {
    const registry = new ToolRegistry();
    registry.register({ name: 'web_fetch', descriptionHash: 'abc' });
    expect(registry.has('web_fetch')).toBe(true);
    expect(registry.names()).toEqual(['web_fetch']);
  });

  it('scopes a child to the intersection of tools', () => {
    const parent = contract('orchestrator', ['read', 'generate', 'git']);
    const child = contract('researcher', ['read', 'generate', 'deploy']);
    expect(effectiveTools(parent, child)).toEqual(['read', 'generate']);
  });
});
