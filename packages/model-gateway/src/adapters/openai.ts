import { ProviderError } from '../errors.js';
import type { ProviderUsage } from '../errors.js';
import type { ProviderAdapter, ProviderCompletionRequest, ProviderCompletionResponse } from '../types.js';
import { toFiniteInt } from '../transport.js';
import type { Transport } from '../transport.js';

export interface OpenAiAdapterConfig {
  apiKey: string;
  baseUrl?: string;
  transport: Transport;
  embedModel?: string;
}

interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** Reasoning tokens are billed like output tokens and are reported *beside* `completion_tokens`. */
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  usage?: OpenAiUsage;
  error?: { message?: string };
}

interface EmbeddingResponse {
  data?: { embedding?: number[] }[];
  error?: { message?: string };
}

/**
 * The usage a response reports, or `null` when it reports none. Reasoning tokens are folded into
 * `tokensOut`: they are charged at the output rate but are absent from `completion_tokens`, so a
 * budget, cap or ledger that ignored them would under-count every reasoning call.
 */
function usageOf(usage: OpenAiUsage | undefined): ProviderUsage | null {
  if (usage === undefined || usage === null) {
    return null;
  }
  const tokensIn = toFiniteInt(usage.prompt_tokens);
  const tokensOut =
    toFiniteInt(usage.completion_tokens) + toFiniteInt(usage.completion_tokens_details?.reasoning_tokens);
  return tokensIn === 0 && tokensOut === 0 ? null : { tokensIn, tokensOut };
}

/** OpenAI chat-completions + embeddings adapter. */
export class OpenAiAdapter implements ProviderAdapter {
  readonly id = 'openai' as const;

  private readonly baseUrl: string;
  readonly embedModel: string;

  constructor(private readonly config: OpenAiAdapterConfig) {
    this.baseUrl = config.baseUrl ?? 'https://api.openai.com';
    this.embedModel = config.embedModel ?? 'text-embedding-3-small';
  }

  async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const messages: { role: string; content: string }[] = [];
    if (request.system !== undefined) {
      messages.push({ role: 'system', content: request.system });
    }
    messages.push({ role: 'user', content: request.prompt });

    const body: Record<string, unknown> = {
      model: request.model,
      messages,
      max_tokens: request.maxTokens ?? 1024,
    };
    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    if (request.seed !== undefined) {
      body.seed = request.seed;
    }
    if (request.responseFormat !== undefined) {
      body.response_format = request.responseFormat;
    }

    const response = await this.config.transport(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    const raw = await response.json();
    if (typeof raw !== 'object' || raw === null) {
      throw new ProviderError('openai', response.status, 'malformed response body', null, true);
    }
    const data = raw as ChatCompletionResponse;

    if (!response.ok) {
      // A provider that answers with an error can still report usage; it is kept so it is charged.
      throw new ProviderError(
        'openai',
        response.status,
        data.error?.message ?? 'openai request failed',
        usageOf(data.usage),
      );
    }

    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    const usage = usageOf(data.usage);
    return {
      text: typeof content === 'string' ? content : '',
      tokensIn: usage?.tokensIn ?? 0,
      tokensOut: usage?.tokensOut ?? 0,
      // Never dropped again: this is what separates a reply cut off at the token ceiling from one that
      // simply is not the JSON the instruction asked for. The two have different fixes.
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
    };
  }

  async embed(text: string): Promise<number[]> {
    const response = await this.config.transport(`${this.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({ model: this.embedModel, input: text }),
    });

    const raw = await response.json();
    if (typeof raw !== 'object' || raw === null) {
      throw new ProviderError('openai', response.status, 'malformed response body', null, true);
    }
    const data = raw as EmbeddingResponse;

    if (!response.ok) {
      throw new ProviderError('openai', response.status, data.error?.message ?? 'openai embed failed');
    }

    const embedding = data.data?.[0]?.embedding;
    return Array.isArray(embedding) ? embedding.filter((value) => typeof value === 'number') : [];
  }
}
