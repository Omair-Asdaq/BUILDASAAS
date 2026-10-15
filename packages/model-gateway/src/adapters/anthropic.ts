import { ProviderError } from '../errors.js';
import type { ProviderUsage } from '../errors.js';
import type { ProviderAdapter, ProviderCompletionRequest, ProviderCompletionResponse } from '../types.js';
import { toFiniteInt } from '../transport.js';
import type { Transport } from '../transport.js';

export interface AnthropicAdapterConfig {
  apiKey: string;
  baseUrl?: string;
  transport: Transport;
}

interface AnthropicMessagesResponse {
  content?: { type?: string; text?: string }[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: { message?: string };
}

/** The usage a response reports, or `null` when it reports none. */
function usageOf(usage: AnthropicMessagesResponse['usage']): ProviderUsage | null {
  if (usage === undefined || usage === null) {
    return null;
  }
  const tokensIn = toFiniteInt(usage.input_tokens);
  const tokensOut = toFiniteInt(usage.output_tokens);
  return tokensIn === 0 && tokensOut === 0 ? null : { tokensIn, tokensOut };
}

/** Anthropic Messages API adapter. */
export class AnthropicAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const;

  private readonly baseUrl: string;

  constructor(private readonly config: AnthropicAdapterConfig) {
    this.baseUrl = config.baseUrl ?? 'https://api.anthropic.com';
  }

  async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxTokens ?? 1024,
      messages: [{ role: 'user', content: request.prompt }],
    };
    if (request.system !== undefined) {
      body.system = request.system;
    }
    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }

    const response = await this.config.transport(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      raw = undefined; // a non-JSON error body must not turn a retryable 429/5xx into a hard failure
    }

    if (!response.ok) {
      const data = (typeof raw === 'object' && raw !== null ? raw : {}) as AnthropicMessagesResponse;
      // The credential is never included in the error message.
      throw new ProviderError(
        'anthropic',
        response.status,
        data.error?.message ?? 'anthropic request failed',
        usageOf(data.usage),
      );
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new ProviderError('anthropic', response.status, 'malformed response body', null, true);
    }
    const data = raw as AnthropicMessagesResponse;

    const text = (data.content ?? [])
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('');
    return {
      text,
      tokensIn: toFiniteInt(data.usage?.input_tokens),
      tokensOut: toFiniteInt(data.usage?.output_tokens),
      // The Messages API reports no reasoning breakdown: `null` names that absence rather than
      // claiming a zero.
      reasoningTokens: null,
      // Anthropic reports `max_tokens`, not `length`; the caller normalises both.
      finishReason: typeof data.stop_reason === 'string' ? data.stop_reason : null,
    };
  }

  embed(_text: string): Promise<number[]> {
    return Promise.reject(new ProviderError('anthropic', 0, 'anthropic embeddings not supported'));
  }
}
