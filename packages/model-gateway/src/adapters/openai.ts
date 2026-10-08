import { ProviderError } from '../errors.js';
import type { ProviderAdapter, ProviderCompletionRequest, ProviderCompletionResponse } from '../types.js';
import { toFiniteInt } from '../transport.js';
import type { Transport } from '../transport.js';

export interface OpenAiAdapterConfig {
  apiKey: string;
  baseUrl?: string;
  transport: Transport;
  embedModel?: string;
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

interface EmbeddingResponse {
  data?: { embedding?: number[] }[];
  error?: { message?: string };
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
      throw new ProviderError('openai', response.status, 'malformed response body');
    }
    const data = raw as ChatCompletionResponse;

    if (!response.ok) {
      throw new ProviderError('openai', response.status, data.error?.message ?? 'openai request failed');
    }

    const content = data.choices?.[0]?.message?.content;
    return {
      text: typeof content === 'string' ? content : '',
      tokensIn: toFiniteInt(data.usage?.prompt_tokens),
      tokensOut: toFiniteInt(data.usage?.completion_tokens),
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
      throw new ProviderError('openai', response.status, 'malformed response body');
    }
    const data = raw as EmbeddingResponse;

    if (!response.ok) {
      throw new ProviderError('openai', response.status, data.error?.message ?? 'openai embed failed');
    }

    const embedding = data.data?.[0]?.embedding;
    return Array.isArray(embedding) ? embedding.filter((value) => typeof value === 'number') : [];
  }
}
