import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { ControlPlaneClient } from './client';
import { followEventStream } from './followEventStream';

export type StreamState = 'connecting' | 'live' | 'down' | 'unsupported';
const DEBOUNCE_MS = 250;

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
  return state;
}
