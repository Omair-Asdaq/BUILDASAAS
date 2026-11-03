import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { ApiError } from './client';
import type { ControlPlaneClient } from './client';
import { followEventStream } from './followEventStream';

export type StreamState = 'connecting' | 'live' | 'down' | 'unsupported';
const DEBOUNCE_MS = 250;
const FALLBACK_POLL_MS = 15_000;

/** Refresh on event bursts and reconnect with the last fully received sequence. */
export function useEventStream(client: ControlPlaneClient): StreamState {
  const queryClient = useQueryClient();
  const supported = typeof ReadableStream !== 'undefined' && typeof TextDecoder !== 'undefined';
  const [state, setState] = useState<StreamState>(supported ? 'connecting' : 'unsupported');
  useEffect(() => {
    if (!supported) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (): void => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries();
      }, DEBOUNCE_MS);
    };
    void followEventStream(client, { state: setState, refresh }, controller.signal);
    return () => {
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, queryClient, supported]);
  useEffect(() => {
    if (state === 'live') return undefined;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({
        // A project-scoped API deliberately denies some operator-only queries; do not retry those
        // every interval. Other failed queries remain eligible to recover from an outage.
        predicate: (query) => !(query.state.error instanceof ApiError && query.state.error.status === 403),
      });
    }, FALLBACK_POLL_MS);
    return () => clearInterval(timer);
  }, [queryClient, state]);
  return state;
}
