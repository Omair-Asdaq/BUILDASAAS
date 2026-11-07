import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONTROL_SETTINGS, DEFAULT_SETTINGS } from '../shared/ipc.js';
import {
  ChatService,
  clipForModel,
  extractCitations,
  requestParameters,
} from './chat.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllGlobals();
});
const raw = {
  id: 'call-stop',
  type: 'function',
  function: { name: 'stop_services', arguments: '{}' },
};

function fixture(
  overrides: { confirmMutating?: boolean; projects?: unknown; model?: string; family?: string } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'desktop-chat-'));
  roots.push(root);
  const stop = vi.fn(async () => ({ api: 'stopped', worker: 'stopped' }));
  const listRuns = vi.fn(async () => []);
  const deps = {
    settings: {
      get: () => ({
        ...DEFAULT_SETTINGS,
        control: {
          ...DEFAULT_CONTROL_SETTINGS,
          chatConfirmMutating: overrides.confirmMutating !== false,
          model: {
            ...DEFAULT_CONTROL_SETTINGS.model,
            provider: 'openai',
            baseUrl: 'https://test.invalid',
            model: overrides.model ?? 'test',
            family: overrides.family ?? '',
          },
        },
      }),
    } as never,
    secrets: { get: (name: string) => (name === 'openaiApiKey' ? 'test-only' : null) } as never,
    control: { listRuns, stop } as never,
    services: { stop, status: () => ({ api: 'stopped' }) } as never,
    projects: (overrides.projects ?? { list: () => [], active: () => null }) as never,
    dir: join(root, 'chats'),
    legacyFile: join(root, 'chat.json'),
  };
  return { deps, stop, listRuns };
}
const response = (message: unknown) =>
  new Response(JSON.stringify({ choices: [{ message }] }), {
    headers: { 'Content-Type': 'application/json' },
  });

describe('durable chat confirmations', () => {
  it('restores exact pending calls after restart and executes only after confirmation', async () => {
    const { deps, stop } = fixture();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(response({ content: 'Review stop', tool_calls: [raw] }))
      .mockResolvedValueOnce(response({ content: 'Stopped' }));
    vi.stubGlobal('fetch', fetchMock);
    const initial = await new ChatService(deps).send({ text: 'Stop services' });
    expect(initial.pending?.toolCalls[0]?.name).toBe('stop_services');
    expect(stop).not.toHaveBeenCalled();
    const restored = new ChatService(deps);
    expect(restored.snapshot()).toEqual(initial);
    await expect(restored.confirm({ conversationId: 'wrong', approved: true })).rejects.toThrow(
      /another conversation/,
    );
    await expect(restored.send({ text: 'new message' })).rejects.toThrow(/pending tool/);
    const result = await restored.confirm({
      conversationId: initial.conversationId,
      approved: true,
    });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.pending).toBeNull();
    expect(new ChatService(deps).snapshot().pending).toBeNull();
  });

  it('declines restored calls without applying a side effect', async () => {
    const { deps, stop } = fixture();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(response({ content: '', tool_calls: [raw] }))
        .mockResolvedValueOnce(response({ content: 'Declined' })),
    );
    const initial = await new ChatService(deps).send({ text: 'Stop' });
    const restored = new ChatService(deps);
    await restored.confirm({ conversationId: initial.conversationId, approved: false });
    expect(stop).not.toHaveBeenCalled();
    expect(restored.history().flatMap((message) => message.toolCalls ?? [])[0]?.status).toBe(
      'denied',
    );
  });

  it('repairs unresolved legacy tool calls before sending the next user message', async () => {
    const { deps, stop } = fixture();
    writeFileSync(
      deps.legacyFile,
      JSON.stringify({
        id: 'legacy',
        messages: [],
        modelMessages: [{ role: 'assistant', content: '', tool_calls: [raw] }],
      }),
    );
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      response({ content: 'Ready' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await new ChatService(deps).send({ text: 'Continue' });
    const bodyText = fetchMock.mock.calls[0]?.[1].body;
    if (typeof bodyText !== 'string') throw new Error('expected JSON request body');
    const body = JSON.parse(bodyText) as { messages: { role: string; tool_call_id?: string }[] };
    const index = body.messages.findIndex((message) => message.role === 'assistant');
    expect(body.messages[index + 1]).toMatchObject({ role: 'tool', tool_call_id: 'call-stop' });
    expect(body.messages[index + 2]?.role).toBe('user');
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('turn correctness', () => {
  it('keeps the user message and records a failure when the provider refuses', async () => {
    const { deps } = fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { message: 'invalid api key' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const service = new ChatService(deps);
    const result = await service.send({ text: 'hello' });
    expect(result.error).toMatch(/rejected this key/);
    expect(result.status).toBe('failed');
    expect(result.messages[0]).toMatchObject({ role: 'user', content: 'hello' });
    expect(result.messages[1]).toMatchObject({ role: 'assistant', status: 'failed' });
    expect(result.messages[1]?.error).toMatch(/rejected this key/);
    const restored = new ChatService(deps).snapshot();
    expect(restored.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
  });

  it('never stores "Running tools…" as assistant content', async () => {
    const { deps, stop } = fixture({ confirmMutating: false });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(response({ content: '', tool_calls: [raw] }))
        .mockResolvedValueOnce(response({ content: 'Stopped.' })),
    );
    const service = new ChatService(deps);
    const result = await service.send({ text: 'Stop' });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(result.messages.some((message) => message.content.includes('Running tools'))).toBe(false);
    expect(result.messages[1]?.content).toBe('');
    expect(result.messages.at(-1)?.content).toBe('Stopped.');
    const persisted = new ChatService(deps).snapshot();
    expect(persisted.messages.some((message) => message.content.includes('Running tools'))).toBe(false);
  });

  it('answers every call in a round and reports unreadable arguments per call', async () => {
    const { deps, stop } = fixture({ confirmMutating: false });
    const bad = {
      id: 'call-list',
      type: 'function',
      function: { name: 'list_runs', arguments: '{"status": ' },
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(response({ content: '', tool_calls: [raw, bad] }))
        .mockResolvedValueOnce(response({ content: 'Done.' })),
    );
    const service = new ChatService(deps);
    const result = await service.send({ text: 'Do both' });
    expect(stop).toHaveBeenCalledTimes(1);
    const calls = result.messages[1]?.toolCalls ?? [];
    expect(calls).toHaveLength(2);
    expect(calls[0]?.status).toBe('done');
    expect(calls[1]?.status).toBe('error');
    expect(calls[1]?.error).toMatch(/invalid arguments/);
    expect(result.messages.at(-1)?.content).toBe('Done.');
  });

  it('rejects a second send while a turn is running', async () => {
    const { deps } = fixture();
    vi.stubGlobal('fetch', vi.fn(async () => response({ content: 'one' })));
    const service = new ChatService(deps);
    const first = service.send({ text: 'first' });
    await expect(service.send({ text: 'second' })).rejects.toThrow(/already running/);
    await first;
  });

  it('refuses reset while a tool call is waiting for a decision', async () => {
    const { deps } = fixture();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response({ content: 'Stop?', tool_calls: [raw] })));
    const service = new ChatService(deps);
    const result = await service.send({ text: 'Stop services' });
    expect(result.pending).not.toBeNull();
    expect(() => service.reset(result.conversationId)).toThrow(/waiting for your decision/);
    expect(service.snapshot().pending).not.toBeNull();
  });

  it('binds a conversation to the project named in the send request', async () => {
    const { deps } = fixture();
    vi.stubGlobal('fetch', vi.fn(async () => response({ content: 'ok' })));
    const service = new ChatService(deps);
    const result = await service.send({ text: 'work here', projectId: 'p-one' });
    expect(result.messages[0]?.projectId).toBe('p-one');
    await expect(service.send({ text: 'and here', projectId: 'p-two' })).rejects.toThrow(
      /bound to another project/,
    );
  });

  it('cancels a running turn and records it as cancelled', async () => {
    const { deps } = fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      ),
    );
    const service = new ChatService(deps);
    const running = service.send({ text: 'wait forever' });
    const id = service.snapshot().conversationId;
    service.cancel(id);
    const result = await running;
    expect(result.status).toBe('failed');
    expect(result.messages.at(-1)?.error).toMatch(/cancelled/i);
  });

  it('sends max_completion_tokens and no temperature to a reasoning family', async () => {
    const { deps } = fixture({ model: 'o3-mini', family: 'openai' });
    const fetchMock = vi.fn(async () => response({ content: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new ChatService(deps);
    await service.send({ text: 'hello' });
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(body.max_completion_tokens).toBe(DEFAULT_CONTROL_SETTINGS.maxTokens);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('max_tokens');
  });
});

describe('caps and citations', () => {
  it('clips a model result into one valid JSON object, never a broken document', () => {
    const clip = clipForModel({ rows: 'x'.repeat(40_000) });
    const parsed = JSON.parse(clip) as { truncated: boolean; preview: string };
    expect(parsed.truncated).toBe(true);
    expect(parsed.preview.length).toBeLessThan(40_000);
    expect(clipForModel({ small: true })).toBe('{"small":true}');
  });

  it('extracts endpoint, decision and run citations without duplicates', () => {
    const citations = extractCitations(
      'See [endpoint:GET /api/runs], [decision:0007-adopt] and [run:abc-1]. Again [run:abc-1].',
    );
    expect(citations).toEqual([
      { kind: 'endpoint', ref: 'GET /api/runs', label: 'GET /api/runs' },
      { kind: 'decision', ref: '0007-adopt', label: '0007-adopt' },
      { kind: 'run', ref: 'abc-1', label: 'abc-1' },
    ]);
  });

  it('omits temperature for a reasoning family and keeps it for a chat family', () => {
    expect(requestParameters('o3-mini', 'openai', 1000)).toEqual({ max_completion_tokens: 1000 });
    expect(requestParameters('gpt-4o', 'openai', 1000)).toEqual({
      temperature: 0.2,
      max_tokens: 1000,
    });
  });
});
