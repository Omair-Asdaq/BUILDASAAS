import type { ModelInfo, ModelTestResult, ProviderConfig } from '../shared/ipc.js';
import { chatCompletionsUrl, requestParameters } from './chat.js';

/**
 * The provider API root is host + prefix (Command Code: /provider); its listing lives at /v1/models.
 * A root that already carries /v1 is not doubled, and a full /models route is accepted as written.
 */
export function modelCatalogUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith('/models')) {
    return base;
  }
  return base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function modelOf(value: unknown): ModelInfo | null {
  if (typeof value === 'string') {
    const id = value.trim();
    return id === '' ? null : { id, name: null, contextWindow: null, maxOutput: null };
  }
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const id =
    typeof record.id === 'string'
      ? record.id.trim()
      : typeof record.name === 'string'
        ? record.name.trim()
        : '';
  if (id === '') {
    return null;
  }
  const limit =
    typeof record.limit === 'object' && record.limit !== null
      ? (record.limit as Record<string, unknown>)
      : {};
  return {
    id,
    name: typeof record.name === 'string' ? record.name : null,
    contextWindow: numberOrNull(
      record.context_window ?? record.context_length ?? record.contextWindow ?? limit.context,
    ),
    maxOutput: numberOrNull(
      record.max_output ?? record.maxOutput ?? record.output_token_limit ?? limit.output,
    ),
  };
}

/** GET the provider's model listing with a key held only in main. Never returns the key. */
export async function fetchProviderModels(baseUrl: string, key: string): Promise<ModelInfo[]> {
  const url = modelCatalogUrl(baseUrl);
  const response = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
    },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload !== null &&
      typeof payload === 'object' &&
      typeof (payload as { error?: unknown }).error === 'object' &&
      (payload as { error?: { message?: unknown } }).error !== null &&
      typeof (payload as { error: { message?: unknown } }).error.message === 'string'
        ? (payload as { error: { message: string } }).error.message
        : `HTTP ${String(response.status)}`;
    throw new Error(`the provider refused the model listing: ${message}`);
  }
  const record =
    payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray(record.data)
      ? record.data
      : Array.isArray(record.models)
        ? record.models
        : [];
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const row of rows) {
    const model = modelOf(row);
    if (model === null || seen.has(model.id)) {
      continue;
    }
    seen.add(model.id);
    models.push(model);
  }
  if (models.length === 0) {
    throw new Error('the provider returned no models for this key');
  }
  return models.sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * One bounded completion against the saved route. It proves the key, the base URL, the model name and
 * the request shape before a worker is started; a refusal is returned, never thrown as a raw dump.
 */
export async function testProviderRoute(
  config: ProviderConfig,
  key: string,
): Promise<ModelTestResult> {
  if (config.baseUrl.trim() === '' || config.model.trim() === '') {
    throw new Error('Save the Base URL and model for this route first.');
  }
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(chatCompletionsUrl(config.baseUrl), {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
        ...requestParameters(config.model, config.family, 32),
      }),
    });
  } catch (error) {
    return {
      ok: false,
      model: config.model,
      ms: Date.now() - started,
      reply: '',
      detail: `The provider could not be reached: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const payload = (await response.json().catch(() => null)) as
    | {
        error?: { message?: string } | string;
        choices?: { message?: { content?: string | null } }[];
      }
    | null;
  const ms = Date.now() - started;
  if (!response.ok) {
    const detail =
      typeof payload?.error === 'string'
        ? payload.error
        : payload?.error?.message ?? `the provider answered HTTP ${String(response.status)}`;
    return {
      ok: false,
      model: config.model,
      ms,
      reply: '',
      detail:
        response.status === 401 || response.status === 403
          ? `The provider rejected this key (HTTP ${String(response.status)}). Provider said: ${detail}`
          : `HTTP ${String(response.status)}: ${detail}`,
    };
  }
  const reply = (payload?.choices?.[0]?.message?.content ?? '').trim();
  return {
    ok: true,
    model: config.model,
    ms,
    reply: reply.length > 120 ? `${reply.slice(0, 117)}…` : reply,
    detail: null,
  };
}
