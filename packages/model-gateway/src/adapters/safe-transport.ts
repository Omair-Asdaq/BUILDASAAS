import { ProviderError, redactProviderError } from '../errors.js';
import type { Transport } from '../transport.js';

/** Preserve ordinary failures unchanged; replace errors whose visible message or name exposes a key. */
function safeFailure(error: unknown, apiKey: string): unknown {
  if (typeof error === 'string') return redactProviderError(error, apiKey, 'provider transport failed');
  if (!(error instanceof Error)) return error;
  const message = redactProviderError(error.message, apiKey, 'provider transport failed');
  const name = redactProviderError(error.name, apiKey, 'Error');
  if (message === error.message && name === error.name) return error;
  const safe = error instanceof ProviderError
    ? new ProviderError(error.provider, error.status, message, error.usage, error.malformed)
    : error instanceof TypeError ? new TypeError(message) : new Error(message);
  safe.name = name;
  return safe;
}

/** Guard both connection failures and failures raised later while consuming a response stream. */
export function safeTransport(transport: Transport, apiKey: string): Transport {
  return async (url, init) => {
    try {
      const response = await transport(url, init);
      const source = response.body;
      if (source === undefined || source === null) return response;
      return { ok: response.ok, status: response.status, json: () => response.json(),
        text: () => response.text(), body: (async function* () {
        try { for await (const chunk of source) yield chunk; }
        catch (error) { throw safeFailure(error, apiKey); }
      })() };
    } catch (error) {
      throw safeFailure(error, apiKey);
    }
  };
}
