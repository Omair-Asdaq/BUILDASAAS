import { describe, expect, it } from 'vitest';
import {
  GEN_AI,
  GEN_AI_DURATION_METRIC,
  GEN_AI_OPERATIONS,
  agentSpanAttributes,
  meshTaskAttributes,
  providerFrom,
} from './index.js';

/**
 * Golden test: lock the exact attribute strings. The GenAI namespace is Development and has
 * renamed fields before, so a churn-induced rename must fail here (one-file fix) — not in prod.
 */
describe('GenAI conventions (golden span)', () => {
  it('pins the exact attribute keys', () => {
    expect(GEN_AI).toEqual({
      operationName: 'gen_ai.operation.name',
      agentName: 'gen_ai.agent.name',
      agentId: 'gen_ai.agent.id',
      providerName: 'gen_ai.provider.name',
      legacySystem: 'gen_ai.system',
      requestModel: 'gen_ai.request.model',
      inputTokens: 'gen_ai.usage.input_tokens',
      outputTokens: 'gen_ai.usage.output_tokens',
      reasoningOutputTokens: 'gen_ai.usage.reasoning.output_tokens',
      conversationId: 'gen_ai.conversation.id',
      toolName: 'gen_ai.tool.name',
      toolCallId: 'gen_ai.tool.call.id',
      errorType: 'error.type',
    });
  });

  it('defines exactly the five agent span operations', () => {
    expect(GEN_AI_OPERATIONS).toEqual([
      'create_agent',
      'invoke_agent_client',
      'invoke_agent_internal',
      'invoke_workflow',
      'execute_tool',
    ]);
    expect(GEN_AI_DURATION_METRIC).toBe('gen_ai.client.operation.duration');
  });
});

describe('agent span attributes', () => {
  it('always sets the operation and only sets present attributes', () => {
    const attributes = agentSpanAttributes({ operation: 'invoke_agent_internal' });
    expect(attributes).toEqual({ 'gen_ai.operation.name': 'invoke_agent_internal' });
  });

  it('builds a full model span', () => {
    const attributes = agentSpanAttributes({
      operation: 'execute_tool',
      agentName: 'backend',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      inputTokens: 100,
      outputTokens: 20,
      reasoningOutputTokens: 400,
      conversationId: 'ctx-1',
      toolName: 'sandbox_exec',
      toolCallId: 'call-1',
    });
    expect(attributes['gen_ai.agent.name']).toBe('backend');
    expect(attributes['gen_ai.provider.name']).toBe('anthropic');
    expect(attributes['gen_ai.usage.reasoning.output_tokens']).toBe(400);
    expect(attributes['gen_ai.tool.call.id']).toBe('call-1');
  });
});

describe('provider coalescing', () => {
  it('prefers the modern key and falls back to the legacy one', () => {
    expect(providerFrom({ 'gen_ai.provider.name': 'openai', 'gen_ai.system': 'legacy' })).toBe('openai');
    expect(providerFrom({ 'gen_ai.system': 'anthropic' })).toBe('anthropic');
    expect(providerFrom({})).toBeUndefined();
  });
});

describe('mesh task attributes', () => {
  it('maps a handoff onto span attributes', () => {
    expect(
      meshTaskAttributes({ from: 'agent:orchestrator', to: 'agent:backend', skillId: 'build-api', trustLabel: 'trusted', state: 'completed' }),
    ).toEqual({
      'mesh.from': 'agent:orchestrator',
      'mesh.to': 'agent:backend',
      'mesh.skill': 'build-api',
      'mesh.trust_label': 'trusted',
      'mesh.state': 'completed',
    });
  });
});
