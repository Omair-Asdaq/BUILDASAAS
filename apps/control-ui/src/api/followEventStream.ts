import type { ControlPlaneClient } from './client';

/** Bound a partial line so a broken or hostile server cannot grow the UI's memory without limit. */
const MAX_LINE_LENGTH = 2 * 1024 * 1024;
const RETRY_MS = 1000;

interface Callbacks {
  state: (state: 'connecting' | 'live' | 'down') => void;
  refresh: () => void;
}

/** Read complete SSE frames. An incomplete frame never advances the saved resume cursor. */
async function readFrames(
  body: ReadableStream<Uint8Array>,
  onFrame: (type: string, id: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const abort = (): void => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  const decoder = new TextDecoder();
  let pending = '';
  let type = '';
  let id = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done || signal.aborted) return;
      pending += decoder.decode(chunk.value, { stream: true });
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        let line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.length > MAX_LINE_LENGTH) throw new Error('event stream line too long');
        if (line === '') {
          if (type === 'ready' || type === 'event') {
            if (!/^\d+$/.test(id)) throw new Error('event stream frame has no valid sequence');
            onFrame(type, id);
          }
          type = '';
          id = '';
        } else if (!line.startsWith(':')) {
          const separator = line.indexOf(':');
          const field = separator === -1 ? line : line.slice(0, separator);
          let value = separator === -1 ? '' : line.slice(separator + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'event') type = value;
          if (field === 'id') id = value;
        }
        newline = pending.indexOf('\n');
      }
      if (pending.length > MAX_LINE_LENGTH) throw new Error('event stream line too long');
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function waitForRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, RETRY_MS);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** Reconnect with the last complete sequence and never put the bearer token in a URL. */
export async function followEventStream(
  client: ControlPlaneClient,
  callbacks: Callbacks,
  signal: AbortSignal,
): Promise<void> {
  let cursor: string | undefined;
  while (!signal.aborted) {
    callbacks.state('connecting');
    try {
      const response = await client.openEventStream(signal, cursor);
      if (signal.aborted) return;
      if (response.status === 401 || response.status === 403 || response.status === 204) {
        callbacks.state('down');
        return;
      }
      if (!response.ok || response.body === null || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
        throw new Error('event stream unavailable');
      }
      await readFrames(response.body, (type, id) => {
        if (type === 'ready') callbacks.state('live');
        callbacks.refresh();
        cursor = id;
      }, signal);
    } catch {
      // A lost connection is retried from the last complete frame; auth refusals stop above.
    }
    if (!signal.aborted) {
      callbacks.state('connecting');
      await waitForRetry(signal);
    }
  }
}
