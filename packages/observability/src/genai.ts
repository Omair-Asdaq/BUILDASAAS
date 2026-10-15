/**
 * OpenTelemetry GenAI semantic conventions (agent spans).
 *
 * The whole `gen_ai.*` namespace is still **Development** (core semconv v1.42.0, 2026-06-12, moved
 * it to `open-telemetry/semantic-conventions-genai`) and has renamed fields before
 * (`gen_ai.system` → `gen_ai.provider.name` in v1.37). So every attribute name lives here, in one
 * module, pinned and locked by a golden-span test — a rename is then a one-file change.
 */

export const GEN_AI = {
  operationName: 'gen_ai.operation.name',
  agentName: 'gen_ai.agent.name',
  agentId: 'gen_ai.agent.id',
  providerName: 'gen_ai.provider.name',
  /** Legacy key replaced by providerName in v1.37; query with COALESCE during the transition. */
  legacySystem: 'gen_ai.system',
  requestModel: 'gen_ai.request.model',
  inputTokens: 'gen_ai.usage.input_tokens',
  outputTokens: 'gen_ai.usage.output_tokens',
  /** v1.41.0 — reasoning models can multiply per-call cost 5–20×; cost pipelines must include it. */
  reasoningOutputTokens: 'gen_ai.usage.reasoning.output_tokens',
  conversationId: 'gen_ai.conversation.id',
  toolName: 'gen_ai.tool.name',
  toolCallId: 'gen_ai.tool.call.id',
  errorType: 'error.type',
} as const;

/** The five agent span operations. */
export const GEN_AI_OPERATIONS = [
  'create_agent',
  'invoke_agent_client',
  'invoke_agent_internal',
  'invoke_workflow',
  'execute_tool',
] as const;

export type GenAiOperation = (typeof GEN_AI_OPERATIONS)[number];

/** Stable metric; prefer it for latency SLOs so dashboards survive span-attribute renames. */
export const GEN_AI_DURATION_METRIC = 'gen_ai.client.operation.duration';

export interface AgentSpanAttributes {
  operation: GenAiOperation;
  agentName?: string;
  /** The agent's stable id (`gen_ai.agent.id`); pinned here so a rename is a one-file change. */
  agentId?: string;
  provider?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  conversationId?: string;
  toolName?: string;
  toolCallId?: string;
  errorType?: string;
}

/** Build the attribute map for one GenAI span, setting only the attributes that are present. */
export function agentSpanAttributes(attrs: AgentSpanAttributes): Record<string, unknown> {
  const out: Record<string, unknown> = { [GEN_AI.operationName]: attrs.operation };
  if (attrs.agentName !== undefined) {
    out[GEN_AI.agentName] = attrs.agentName;
  }
  if (attrs.agentId !== undefined) {
    out[GEN_AI.agentId] = attrs.agentId;
  }
  if (attrs.provider !== undefined) {
    out[GEN_AI.providerName] = attrs.provider;
  }
  if (attrs.model !== undefined) {
    out[GEN_AI.requestModel] = attrs.model;
  }
  if (attrs.inputTokens !== undefined) {
    out[GEN_AI.inputTokens] = attrs.inputTokens;
  }
  if (attrs.outputTokens !== undefined) {
    out[GEN_AI.outputTokens] = attrs.outputTokens;
  }
  if (attrs.reasoningOutputTokens !== undefined) {
    out[GEN_AI.reasoningOutputTokens] = attrs.reasoningOutputTokens;
  }
  if (attrs.conversationId !== undefined) {
    out[GEN_AI.conversationId] = attrs.conversationId;
  }
  if (attrs.toolName !== undefined) {
    out[GEN_AI.toolName] = attrs.toolName;
  }
  if (attrs.toolCallId !== undefined) {
    out[GEN_AI.toolCallId] = attrs.toolCallId;
  }
  if (attrs.errorType !== undefined) {
    out[GEN_AI.errorType] = attrs.errorType;
  }
  return out;
}

/** Read the provider under either the modern or legacy key (v1.37 rename transition). */
export function providerFrom(attributes: Record<string, unknown>): string | undefined {
  const modern = attributes[GEN_AI.providerName];
  if (typeof modern === 'string') {
    return modern;
  }
  const legacy = attributes[GEN_AI.legacySystem];
  return typeof legacy === 'string' ? legacy : undefined;
}

/** Map a mesh handoff onto span attributes so the mesh tree and the trace tree are the same shape. */
export function meshTaskAttributes(task: {
  from: string;
  to: string;
  skillId: string;
  trustLabel: string;
  state: string;
}): Record<string, unknown> {
  return {
    'mesh.from': task.from,
    'mesh.to': task.to,
    'mesh.skill': task.skillId,
    'mesh.trust_label': task.trustLabel,
    'mesh.state': task.state,
  };
}
