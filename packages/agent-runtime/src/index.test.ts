import { describe, expect, it } from 'vitest';
import { PRIVILEGED_CAPABILITIES, ToolRegistry, canProcessUntrusted, effectiveTools } from './index.js';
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

  it('refuses a re-registration whose description hash changed (anti rug-pull)', () => {
    const registry = new ToolRegistry();
    registry.register({ name: 'web_fetch', descriptionHash: 'abc' });
    // The identical description is a no-op...
    expect(() => registry.register({ name: 'web_fetch', descriptionHash: 'abc' })).not.toThrow();
    // ...but a changed one would swap what a human approved, so it is refused.
    expect(() => registry.register({ name: 'web_fetch', descriptionHash: 'changed' })).toThrow(
      /re-approval required/,
    );
  });
});

function untrustedContract(allowedActions: string[]): AgentContract {
  const base = contract('agent:untrusted', []);
  return { ...base, trustInput: 'untrusted', policyScope: { ...base.policyScope, allowedActions } };
}

describe('rule of two', () => {
  it('disqualifies untrusted input for every privileged action, not just deploy', () => {
    for (const action of PRIVILEGED_CAPABILITIES) {
      expect(canProcessUntrusted(untrustedContract([action])), action).toBe(false);
    }
    // Untrusted input with no privileged action is allowed...
    expect(canProcessUntrusted(untrustedContract([]))).toBe(true);
    // ...and an agent not declared for untrusted input is not admitted to process it.
    expect(canProcessUntrusted(contract('agent:trusted', []))).toBe(false);
  });
});
