import { describe, expect, it } from 'vitest';
import { DefaultModelGateway, OpenAiAdapter, defaultTransport } from './index.js';

/**
 * Live smoke test against a real OpenAI-compatible gateway (Groq by default). Skipped unless
 * LIVE_MODEL=1 and the key/base-url/model are present, so `pnpm verify` stays offline.
 */
const apiKey = process.env.MODEL_API_KEY ?? '';
const baseUrl = process.env.MODEL_BASE_URL ?? '';
const model = process.env.MODEL_NAME ?? '';
const enabled = process.env.LIVE_MODEL === '1' && apiKey !== '' && baseUrl !== '' && model !== '';

describe.skipIf(!enabled)('live model gateway (Groq / OpenAI-compatible)', () => {
  it('completes a prompt through the guarded transport and records cost', async () => {
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey, baseUrl, transport: defaultTransport }) },
      routes: { M: [{ provider: 'openai', model }] },
      pricing: [{ provider: 'openai', model, inputPerMillion: 0.59, outputPerMillion: 0.79 }],
    });

    const result = await gateway.complete({
      tier: 'M',
      prompt: 'Reply with exactly the word: OK',
      maxTokens: 256,
      promptVersion: 'live-smoke-v1',
    });

    expect(result.provider).toBe('openai');
    expect(result.model).toBe(model);
    expect(result.text.length).toBeGreaterThan(0);
    expect(result.tokensOut).toBeGreaterThan(0);
    expect(result.cached).toBe(false);
    expect(result.costUsd).toBeGreaterThanOrEqual(0);
  }, 60_000);
});
