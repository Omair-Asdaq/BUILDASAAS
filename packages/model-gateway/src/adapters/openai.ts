import { ProviderError, redactProviderError } from '../errors.js';
import type { ProviderUsage } from '../errors.js';
import { parseSse } from '../sse.js';
import type {
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderCompletionResponse,
  ProviderStreamEvent,
} from '../types.js';
import { toFiniteInt } from '../transport.js';
import type { Transport } from '../transport.js';
import { safeTransport } from './safe-transport.js';

export interface OpenAiAdapterConfig {
  apiKey: string;
  baseUrl?: string;
  transport: Transport;
  embedModel?: string;
  /**
   * Chooses the request-body key for the output ceiling, per model. Reasoning models (the o-series,
   * gpt-5) reject `max_tokens` and expect `max_completion_tokens`, so sending the wrong key either
   * errors or silently ignores the ceiling. Defaults to {@link defaultMaxTokensParam}; set it when a
   * self-hosted gateway names its reasoning models differently.
   */
  maxTokensParam?: (model: string) => 'max_tokens' | 'max_completion_tokens';
}

/**
 * The body key for the output ceiling. The o-series and gpt-5 reasoning models expect
 * `max_completion_tokens`; every other chat model still uses `max_tokens`.
 */
function defaultMaxTokensParam(model: string): 'max_tokens' | 'max_completion_tokens' {
  return /^(o[1-9]|gpt-5)/i.test(model) ? 'max_completion_tokens' : 'max_tokens';
}

interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** A breakdown of `completion_tokens`: the reasoning share of it, not tokens beside it. */
  completion_tokens_details?: { reasoning_tokens?: number | null } | null;
  /** The share of `prompt_tokens` served from the provider's prompt cache. */
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  usage?: OpenAiUsage | null;
  error?: { message?: string };
}

interface ChatCompletionChunk {
  choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
  usage?: OpenAiUsage | null;
  error?: { message?: string };
}

interface EmbeddingResponse {
  data?: { embedding?: number[] }[];
  error?: { message?: string };
}

/**
 * The reasoning tokens the response reported, or `null` when it reported no breakdown at all. An
 * absent or null `completion_tokens_details` or `reasoning_tokens` is not the same fact as a reported
 * zero: only the former means the provider declined to separate reasoning from the payload.
 */
function reasoningOf(usage: OpenAiUsage): number | null {
  const reasoning = usage.completion_tokens_details?.reasoning_tokens;
  return reasoning === undefined || reasoning === null ? null : toFiniteInt(reasoning);
}

/**
 * The usage a response reports, or `null` when it reports none.
 *
 * Reasoning tokens are a **share** of `completion_tokens` on this wire (measured 2026-10-17 against the
 * Command Code provider: completion 683 = reasoning 606 + a 60-word answer; OpenAI documents the same).
 * Adding them again billed every reasoning call's output about twice — which also tripped cost caps on
 * runs that had not spent their budget. Only a provider that reports more reasoning than completion is
 * treated as reporting them beside it. Cached prompt tokens are a share of `prompt_tokens`, carried out
 * so they are priced at the cached rate.
 */
function usageOf(usage: OpenAiUsage | null | undefined): ProviderUsage | null {
  if (usage === undefined || usage === null) {
    return null;
  }
  if (!Number.isSafeInteger(usage.prompt_tokens) || (usage.prompt_tokens ?? -1) < 0 ||
      !Number.isSafeInteger(usage.completion_tokens) || (usage.completion_tokens ?? -1) < 0) {
    return null;
  }
  const tokensIn = toFiniteInt(usage.prompt_tokens);
  const reasoning = reasoningOf(usage);
  const completion = toFiniteInt(usage.completion_tokens);
  const tokensOut = reasoning !== null && reasoning > completion ? completion + reasoning : completion;
  const cachedTokensIn = Math.min(toFiniteInt(usage.prompt_tokens_details?.cached_tokens), tokensIn);
  return {
    tokensIn,
    tokensOut,
    ...(reasoning === null ? {} : { reasoningTokens: reasoning }),
    ...(cachedTokensIn > 0 ? { cachedTokensIn } : {}),
  };
}

/** OpenAI chat-completions + embeddings adapter. */
export class OpenAiAdapter implements ProviderAdapter {
  readonly id = 'openai' as const;

  private readonly baseUrl: string;
  private readonly transport: Transport;
  readonly embedModel: string;

  constructor(private readonly config: OpenAiAdapterConfig) {
    this.baseUrl = config.baseUrl ?? 'https://api.openai.com';
    this.transport = safeTransport(config.transport, config.apiKey);
    this.embedModel = config.embedModel ?? 'text-embedding-3-small';
  }

  async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const response = await this.post(
      this.requestBody(request),
      request.signal,
      request.idempotencyKey,
    );

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      raw = undefined; // a non-JSON error body (an HTML error page, say) must not disable retries
    }

    if (!response.ok) {
      const data = (typeof raw === 'object' && raw !== null ? raw : {}) as ChatCompletionResponse;
      // A provider that answers with an error can still report usage; it is kept so it is charged.
      throw new ProviderError(
        'openai',
        response.status,
        redactProviderError(data.error?.message, this.config.apiKey, 'openai request failed'),
        usageOf(data.usage),
      );
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new ProviderError('openai', response.status, 'malformed response body', null, true);
    }
    const data = raw as ChatCompletionResponse;

    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    const usage = usageOf(data.usage);
    if (usage === null) {
      throw new ProviderError('openai', response.status, 'missing or invalid usage in response', null, true);
    }
    return {
      text: typeof content === 'string' ? content : '',
      tokensIn: usage?.tokensIn ?? 0,
      tokensOut: usage?.tokensOut ?? 0,
      reasoningTokens: usage?.reasoningTokens ?? null,
      ...(usage?.cachedTokensIn === undefined ? {} : { cachedTokensIn: usage.cachedTokensIn }),
      // Never dropped again: this is what separates a reply cut off at the token ceiling from one that
      // simply is not the JSON the instruction asked for. The two have different fixes.
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
    };
  }

  /** Chat-completions streaming. `stream_options.include_usage` makes the last chunk carry usage. */
  async *stream(request: ProviderCompletionRequest): AsyncGenerator<ProviderStreamEvent> {
    const response = await this.post(
      {
        ...this.requestBody(request),
        stream: true,
        stream_options: { include_usage: true },
      },
      request.signal,
      request.idempotencyKey,
    );
    if (!response.ok) {
      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        raw = undefined;
      }
      const data = (typeof raw === 'object' && raw !== null ? raw : {}) as ChatCompletionResponse;
      throw new ProviderError(
        'openai',
        response.status,
        redactProviderError(data.error?.message, this.config.apiKey, 'openai request failed'),
        usageOf(data.usage),
      );
    }
    if (response.body === undefined || response.body === null) {
      throw new ProviderError(
        'openai',
        response.status,
        'streamed response has no body',
        null,
        true,
      );
    }
    let finishReason: string | null = null;
    let usage: ProviderUsage | null = null;
    let complete = false;
    for await (const event of parseSse(response.body)) {
      if (event.data === '[DONE]') {
        complete = true;
        break;
      }
      let chunk: ChatCompletionChunk;
      try {
        chunk = JSON.parse(event.data) as ChatCompletionChunk;
      } catch {
        throw new ProviderError('openai', response.status, 'malformed stream chunk', null, true);
      }
      if (chunk.error !== undefined) {
        throw new ProviderError(
          'openai',
          500,
          redactProviderError(chunk.error.message, this.config.apiKey, 'openai stream failed'),
          usage,
        );
      }
      const choice = chunk.choices?.[0];
      const delta = choice?.delta?.content;
      if (typeof delta === 'string' && delta !== '') {
        yield { type: 'text', text: delta };
      }
      if (typeof choice?.finish_reason === 'string') {
        finishReason = choice.finish_reason;
      }
      usage = usageOf(chunk.usage) ?? usage;
    }
    if (!complete) {
      // The body ended without `[DONE]`: a dropped connection, not an answer. Reported with whatever
      // usage arrived, so the attempt is charged rather than cached as complete.
      throw new ProviderError('openai', 0, 'stream ended before [DONE]', usage);
    }
    if (usage === null) {
      throw new ProviderError('openai', response.status, 'missing or invalid usage in stream', null, true);
    }
    yield {
      type: 'done',
      tokensIn: usage?.tokensIn ?? 0,
      tokensOut: usage?.tokensOut ?? 0,
      reasoningTokens: usage?.reasoningTokens ?? null,
      ...(usage?.cachedTokensIn === undefined ? {} : { cachedTokensIn: usage.cachedTokensIn }),
      finishReason,
    };
  }

  private requestBody(request: ProviderCompletionRequest): Record<string, unknown> {
    const messages: { role: string; content: string }[] = [];
    if (request.system !== undefined) {
      messages.push({ role: 'system', content: request.system });
    }
    messages.push({ role: 'user', content: request.prompt });

    const maxTokensKey = (this.config.maxTokensParam ?? defaultMaxTokensParam)(request.model);
    const body: Record<string, unknown> = {
      model: request.model,
      messages,
      [maxTokensKey]: request.maxTokens ?? 1024,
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
    if (request.reasoningEffort !== undefined) {
      body.reasoning_effort = request.reasoningEffort;
    }
    return body;
  }

  private post(body: Record<string, unknown>, signal?: AbortSignal, idempotencyKey?: string) {
    return this.transport(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.apiKey}`,
        ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }),
      },
      body: JSON.stringify(body),
      // The caller's abort, if any: the transport combines it with its own timeout.
      ...(signal === undefined ? {} : { signal }),
    });
  }

  async embed(text: string): Promise<number[]> {
    const response = await this.transport(`${this.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({ model: this.embedModel, input: text }),
    });

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      raw = undefined;
    }

    if (!response.ok) {
      const data = (typeof raw === 'object' && raw !== null ? raw : {}) as EmbeddingResponse;
      throw new ProviderError(
        'openai',
        response.status,
        redactProviderError(data.error?.message, this.config.apiKey, 'openai embed failed'),
      );
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new ProviderError('openai', response.status, 'malformed response body', null, true);
    }
    const data = raw as EmbeddingResponse;

    const embedding: unknown = data.data?.[0]?.embedding;
    // A shape that is not a non-empty vector of finite numbers is a failed step, not a valid
    // (if lossy) embedding: silently dropping components would return a shorter vector that compares
    // against nothing, so fail closed instead.
    if (!Array.isArray(embedding) || embedding.length === 0) {
      throw new ProviderError(
        'openai',
        response.status,
        'malformed embedding response',
        null,
        true,
      );
    }
    const vector: number[] = [];
    for (const component of embedding) {
      if (typeof component !== 'number' || !Number.isFinite(component)) {
        throw new ProviderError(
          'openai',
          response.status,
          'malformed embedding response',
          null,
          true,
        );
      }
      vector.push(component);
    }
    return vector;
  }
}
