import { describe, expect, it, vi } from 'vitest';

import type { ControlPlaneClient } from './client';
import { followEventStream } from './followEventStream';

function stream(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

describe('authenticated event following', () => {
  it('reconnects from the last complete frame, not a partial frame', async () => {
    const open = vi.fn()
      .mockResolvedValueOnce(stream(['id: 12\r\nevent: rea', 'dy\r\ndata: {}\r\n\r\nid: 13\nevent: event\ndata: {}\n\n', 'id: 14\nevent: event\n']))
      .mockResolvedValueOnce(stream(['id: 13\nevent: ready\ndata: {}\n\nid: 14\nevent: event\ndata: {}\n\n']));
    const client = { openEventStream: open } as unknown as ControlPlaneClient;
    const controller = new AbortController();
    const refresh = vi.fn(() => { if (refresh.mock.calls.length === 4) controller.abort(); });
    const state = vi.fn();
    await followEventStream(client, { state, refresh }, controller.signal);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[0]?.[1]).toBeUndefined();
    expect(open.mock.calls[1]?.[1]).toBe('13');
    expect(refresh).toHaveBeenCalledTimes(4);
    expect(state.mock.calls.filter(([value]) => value === 'live')).toHaveLength(2);
  });

  it('stops on an authentication refusal', async () => {
    const open = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    const state = vi.fn();
    await followEventStream({ openEventStream: open } as unknown as ControlPlaneClient,
      { state, refresh: vi.fn() }, new AbortController().signal);
    expect(open).toHaveBeenCalledTimes(1);
    expect(state).toHaveBeenLastCalledWith('down');
  });

  it('cancels a pending read on sign out or unmount', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const open = vi.fn().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    const controller = new AbortController();
    const following = followEventStream({ openEventStream: open } as unknown as ControlPlaneClient,
      { state: vi.fn(), refresh: vi.fn() }, controller.signal);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    controller.abort();
    await following;
    expect(cancel).toHaveBeenCalledOnce();
  });
});
