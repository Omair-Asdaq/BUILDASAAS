import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import type { ControlPlaneClient } from './client';

/** `down` is a closed source the browser will not retry (e.g. the API refused the token). */
export type StreamState = 'connecting' | 'live' | 'down' | 'unsupported';

/** One refetch per burst: a stage transition appends several events within milliseconds. */
const DEBOUNCE_MS = 250;

/**
 * Follows `/api/stream` and refreshes what is on screen when the chain grows. The browser's
 * `EventSource` reconnects on its own and resends `Last-Event-ID`, so nothing is replayed or skipped
 * across a drop; this hook only reports the state so the operator can see when the view is stale.
 */
export function useEventStream(client: ControlPlaneClient): StreamState {
  const queryClient = useQueryClient();
  const [state, setState] = useState<StreamState>(() =>
    typeof EventSource === 'undefined' ? 'unsupported' : 'connecting',
  );

  useEffect(() => {
    if (typeof EventSource === 'undefined') {
      return undefined;
    }
    const source = new EventSource(client.streamUrl());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (): void => {
      if (timer !== undefined) {
        return;
      }
      timer = setTimeout(() => {
        timer = undefined;
        void queryClient.invalidateQueries();
      }, DEBOUNCE_MS);
    };
    source.addEventListener('ready', () => setState('live'));
    source.addEventListener('event', refresh);
    source.onerror = () => setState(source.readyState === EventSource.CLOSED ? 'down' : 'connecting');
    source.onopen = () => setState('live');
    return () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      source.close();
    };
  }, [client, queryClient]);

  return state;
}
