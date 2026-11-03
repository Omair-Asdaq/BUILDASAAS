import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './client';
import type { ControlPlaneClient } from './client';
import { useEventStream } from './useEventStream';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('refresh when the event stream is unavailable', () => {
  it('refreshes active run data periodically and stops on unmount', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('ReadableStream', undefined);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const query = vi.fn<() => Promise<string>>().mockResolvedValueOnce('pending').mockResolvedValue('succeeded');
    const client = {} as ControlPlaneClient;
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const rendered = renderHook(() => {
      const state = useEventStream(client);
      const run = useQuery({ queryKey: ['run', 'fixture'], queryFn: query });
      return { state, status: run.data };
    }, { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(rendered.result.current.state).toBe('unsupported');
    expect(query).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(query).toHaveBeenCalledTimes(2);
    expect(rendered.result.current.status).toBe('succeeded');
    rendered.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(query).toHaveBeenCalledTimes(2);
    queryClient.clear();
  });

  it('polls after a stream denial without repeatedly retrying forbidden controls', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('ReadableStream', class {});
    vi.stubGlobal('TextDecoder', class {});
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const run = vi.fn().mockResolvedValue('pending');
    const forbidden = vi.fn().mockRejectedValue(new ApiError(403, 'not available'));
    const client = { openEventStream: () => Promise.resolve({ status: 403 } as Response) } as unknown as ControlPlaneClient;
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const rendered = renderHook(() => {
      const state = useEventStream(client);
      useQuery({ queryKey: ['run', 'fixture'], queryFn: run });
      useQuery({ queryKey: ['kill-switch'], queryFn: forbidden });
      return state;
    }, { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(rendered.result.current).toBe('down');
    expect(run).toHaveBeenCalledTimes(1);
    expect(forbidden).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(run).toHaveBeenCalledTimes(2);
    expect(forbidden).toHaveBeenCalledTimes(1);
    rendered.unmount();
    queryClient.clear();
  });

  it('stops periodic refresh while the stream is live', async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('event: ready\nid: 1\ndata: {}\n\n')); },
    });
    const client = { openEventStream: () => Promise.resolve(new Response(body, {
      headers: { 'Content-Type': 'text/event-stream' },
    })) } as unknown as ControlPlaneClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const run = vi.fn().mockResolvedValue('pending');
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    const rendered = renderHook(() => {
      const state = useEventStream(client);
      useQuery({ queryKey: ['run', 'fixture'], queryFn: run });
      return state;
    }, { wrapper });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(rendered.result.current).toBe('live');
    const calls = run.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(run).toHaveBeenCalledTimes(calls);
    rendered.unmount();
    queryClient.clear();
  });
});
