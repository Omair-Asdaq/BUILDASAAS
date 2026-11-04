import { ProviderError, redactProviderError } from '../errors.js';
import type { ProviderUsage } from '../errors.js';
import { parseSse } from '../sse.js';
import type {
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderCompletionResponse,
  ProviderStreamEvent,
} from '../types.js';
import type { Transport } from '../transport.js';
import { safeTransport } from './safe-transport.js';

export interface AnthropicAdapterConfig {
  apiKey: string;
  baseUrl?: string;
  transport: Transport;
}

interface AnthropicMessagesResponse {
  content?: { type?: string; text?: string }[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number } | null;
  error?: { message?: string };
}

interface AnthropicStreamEvent {
  type?: string;
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
  delta?: { type?: string; text?: string; stop_reason?: string };
  usage?: { output_tokens?: number };
  error?: { message?: string };
}

/** The usage a response reports, or `null` when it reports none. */
function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function usageOf(usage: AnthropicMessagesResponse['usage']): ProviderUsage | null {
  if (usage === undefined || usage === null || !isTokenCount(usage.input_tokens) || !isTokenCount(usage.output_tokens)) {
    return null;
  }
  return { tokensIn: usage.input_tokens, tokensOut: usage.output_tokens };
}

/** Anthropic Messages API adapter. */
export class AnthropicAdapter implements ProviderAdapter {
  readonly id = 'anthropic' as const;

  private readonly baseUrl: string;
  private readonly transport: Transport;

  constructor(private readonly config: AnthropicAdapterConfig) {
    this.baseUrl = config.baseUrl ?? 'https://api.anthropic.com';
    this.transport = safeTransport(config.transport, config.apiKey);
  }

  async complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    const response = await this.post(this.requestBody(request), request.signal);

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      raw = undefined; // a non-JSON error body must not turn a retryable 429/5xx into a hard failure
    }

    if (!response.ok) {
      const data = (
        typeof raw === 'object' && raw !== null ? raw : {}
      ) as AnthropicMessagesResponse;
      // The credential is never included in the error message.
      throw new ProviderError(
        'anthropic',
        response.status,
        redactProviderError(data.error?.message, this.config.apiKey, 'anthropic request failed'),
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
    const usage = usageOf(data.usage);
    if (usage === null) {
      throw new ProviderError('anthropic', response.status, 'missing or invalid usage in response', null, true);
    }
    return {
      text,
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut,
      // The Messages API reports no reasoning breakdown: `null` names that absence rather than
      // claiming a zero.
      reasoningTokens: null,
      // Anthropic reports `max_tokens`, not `length`; the caller normalises both.
      finishReason: typeof data.stop_reason === 'string' ? data.stop_reason : null,
    };
  }

  /** Messages streaming: text arrives as `content_block_delta`, usage on `message_start`/`message_delta`. */
  async *stream(request: ProviderCompletionRequest): AsyncGenerator<ProviderStreamEvent> {
    const response = await this.post(
      { ...this.requestBody(request), stream: true },
      request.signal,
    );
    if (!response.ok) {
      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        raw = undefined;
      }
      const data = (
        typeof raw === 'object' && raw !== null ? raw : {}
      ) as AnthropicMessagesResponse;
      throw new ProviderError(
        'anthropic',
        response.status,
        redactProviderError(data.error?.message, this.config.apiKey, 'anthropic request failed'),
        usageOf(data.usage),
      );
    }
    if (response.body === undefined || response.body === null) {
      throw new ProviderError(
        'anthropic',
        response.status,
        'streamed response has no body',
        null,
        true,
      );
    }
    let tokensIn: number | null = null;
    let tokensOut: number | null = null;
    let finishReason: string | null = null;
    let complete = false;
    for await (const event of parseSse(response.body)) {
      let data: AnthropicStreamEvent;
      try {
        data = JSON.parse(event.data) as AnthropicStreamEvent;
      } catch {
        throw new ProviderError('anthropic', response.status, 'malformed stream event', null, true);
      }
      switch (data.type) {
        case 'message_start':
          tokensIn = isTokenCount(data.message?.usage?.input_tokens) ? data.message.usage.input_tokens : null;
          break;
        case 'content_block_delta':
          if (data.delta?.type === 'text_delta' && typeof data.delta.text === 'string') {
            yield { type: 'text', text: data.delta.text };
          }
          break;
        case 'message_delta':
          if (typeof data.delta?.stop_reason === 'string') {
            finishReason = data.delta.stop_reason;
          }
          // Cumulative: the output count so far, not an increment.
          if (data.usage?.output_tokens !== undefined) {
            tokensOut = isTokenCount(data.usage.output_tokens) ? data.usage.output_tokens : null;
          }
          break;
        case 'message_stop':
          complete = true;
          break;
        case 'error':
          throw new ProviderError(
            'anthropic',
            500,
            redactProviderError(data.error?.message, this.config.apiKey, 'anthropic stream failed'),
            null, // A cumulative count before an error is not necessarily final usage.
          );
        default:
          break;
      }
    }
    if (!complete) {
      // The body ended without `message_stop`: a dropped connection, not an answer.
      throw new ProviderError(
        'anthropic',
        0,
        'stream ended before message_stop',
        null, // The last observed cumulative count may omit work after the connection dropped.
      );
    }
    if (tokensIn === null || tokensOut === null) {
      throw new ProviderError('anthropic', response.status, 'missing or invalid usage in stream', null, true);
    }
    yield { type: 'done', tokensIn, tokensOut, reasoningTokens: null, finishReason };
  }

  private requestBody(request: ProviderCompletionRequest): Record<string, unknown> {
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
    return body;
  }

  private post(body: Record<string, unknown>, signal?: AbortSignal) {
    return this.transport(`${this.baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      // The caller's abort, if any: the transport combines it with its own timeout.
      ...(signal === undefined ? {} : { signal }),
    });
  }

  embed(_text: string): Promise<number[]> {
    return Promise.reject(new ProviderError('anthropic', 0, 'anthropic embeddings not supported'));
  }
}
