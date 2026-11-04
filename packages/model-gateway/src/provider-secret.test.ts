import { describe, expect, it } from 'vitest';
import { AnthropicAdapter, DefaultModelGateway, OpenAiAdapter } from './index.js';
import type { HttpResponse, ProviderAdapter, Transport } from './index.js';

const SECRET = 'fixture-provider+secret/123';
const request = { model: 'fixture', prompt: 'fixture' };
const errorMessage = `provider rejected ${SECRET} and ${encodeURIComponent(SECRET)}`;
const response = (status: number, body: unknown): HttpResponse => ({
  ok: status >= 200 && status < 300, status,
  json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)),
});
const errorTransport: Transport = () => Promise.resolve(response(401, { error: { message: errorMessage } }));

async function rejectedMessage(operation: () => Promise<unknown>): Promise<string> {
  try { await operation(); } catch (error) { return String(error); }
  throw new Error('expected the operation to fail');
}

describe('provider error credential handling', () => {
  for (const [name, make] of [
    ['openai', (transport: Transport): ProviderAdapter => new OpenAiAdapter({ apiKey: SECRET, transport })],
    ['anthropic', (transport: Transport): ProviderAdapter => new AnthropicAdapter({ apiKey: SECRET, transport })],
  ] as const) {
    it(`${name} removes echoed keys from completion and failed HTTP stream errors`, async () => {
      const adapter = make(errorTransport);
      for (const operation of [
        () => adapter.complete(request),
        async () => { for await (const _item of adapter.stream!(request)) { /* consume */ } },
      ]) {
        const message = await rejectedMessage(operation);
        expect(message).not.toContain(SECRET);
        expect(message).not.toContain(encodeURIComponent(SECRET));
        expect(message).toContain('[redacted]');
      }
    });

    it(`${name} removes echoed keys from a successful HTTP stream error event`, async () => {
      const event = name === 'openai'
        ? { error: { message: errorMessage } }
        : { type: 'error', error: { message: errorMessage } };
      const transport: Transport = () => Promise.resolve({ ...response(200, {}),
        body: (async function* () { await Promise.resolve(); yield Buffer.from(`data: ${JSON.stringify(event)}\n\n`); })() });
      const adapter = make(transport);
      const message = await rejectedMessage(async () => {
        for await (const _item of adapter.stream!(request)) { /* consume */ }
      });
      expect(message).not.toContain(SECRET);
      expect(message).not.toContain(encodeURIComponent(SECRET));
      expect(message).toContain('[redacted]');
    });
  }

  it('removes echoed keys from embedding errors and propagated gateway errors', async () => {
    const adapter = new OpenAiAdapter({ apiKey: SECRET, transport: errorTransport });
    const embedding = await rejectedMessage(() => adapter.embed('fixture'));
    expect(embedding).not.toContain(SECRET);
    expect(embedding).not.toContain(encodeURIComponent(SECRET));
    expect(embedding).toContain('[redacted]');
    const gateway = new DefaultModelGateway({ providers: { openai: adapter },
      routes: { M: [{ provider: 'openai', model: 'fixture' }] }, retry: { maxAttempts: 1, baseDelayMs: 0 } });
    const completion = await rejectedMessage(() => gateway.complete({ tier: 'M', prompt: 'fixture' }));
    expect(completion).not.toContain(SECRET);
    expect(completion).not.toContain(encodeURIComponent(SECRET));
    expect(completion).toContain('[redacted]');
  });

  it('removes keys from transport exceptions without calling a real provider', async () => {
    const transport: Transport = () => Promise.reject(new Error(`transport rejected ${SECRET}`));
    for (const adapter of [new OpenAiAdapter({ apiKey: SECRET, transport }),
      new AnthropicAdapter({ apiKey: SECRET, transport })]) {
      const message = await rejectedMessage(() => adapter.complete(request));
      expect(message).not.toContain(SECRET);
      expect(message).toContain('[redacted]');
    }
    const openai = new OpenAiAdapter({ apiKey: SECRET, transport });
    expect(await rejectedMessage(() => openai.embed('fixture'))).not.toContain(SECRET);
    const gateway = new DefaultModelGateway({ providers: { openai },
      routes: { M: [{ provider: 'openai', model: 'fixture' }] }, retry: { maxAttempts: 1, baseDelayMs: 0 } });
    expect(await rejectedMessage(() => gateway.complete({ tier: 'M', prompt: 'fixture' }))).not.toContain(SECRET);
  });

  it('removes keys from a response stream that throws during iteration', async () => {
    const transport: Transport = () => Promise.resolve({ ...response(200, {}),
      body: (async function* () { await Promise.resolve(); throw new Error(`stream failed ${SECRET}`); })() });
    for (const adapter of [new OpenAiAdapter({ apiKey: SECRET, transport }),
      new AnthropicAdapter({ apiKey: SECRET, transport })]) {
      const message = await rejectedMessage(async () => {
        for await (const _item of adapter.stream(request)) { /* consume */ }
      });
      expect(message).not.toContain(SECRET);
      expect(message).toContain('[redacted]');
    }
  });
});
