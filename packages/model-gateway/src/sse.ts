/** One server-sent event: its `event:` name (absent for the default) and its joined `data:` lines. */
export interface SseEvent {
  event?: string;
  data: string;
}

/**
 * Parses a `text/event-stream` body into events. Chunks may split anywhere — inside a line, inside a
 * multi-byte character — so bytes are decoded as a stream and events are cut only at a blank line.
 * Comment lines (`:`) and unknown fields are ignored, as the SSE spec requires.
 */
export async function* parseSse(body: AsyncIterable<Uint8Array>): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    yield* drain();
  }
  buffer += decoder.decode();
  buffer += '\n\n';
  yield* drain(true);

  function* drain(final = false): Generator<SseEvent> {
    // A trailing CR may be the first half of a CRLF split across chunks: normalising it alone would
    // turn `\r` + `\n` into two line breaks — a false blank line that cuts one event in two.
    const held = !final && buffer.endsWith('\r') ? '\r' : '';
    buffer = (held === '' ? buffer : buffer.slice(0, -1)).replace(/\r\n?/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const parsed = parseBlock(block);
      if (parsed !== undefined) {
        yield parsed;
      }
      boundary = buffer.indexOf('\n\n');
    }
    buffer += held;
  }
}

function parseBlock(block: string): SseEvent | undefined {
  let event: string | undefined;
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) {
      continue;
    }
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') {
      event = value;
    } else if (field === 'data') {
      data.push(value);
    }
  }
  if (data.length === 0) {
    return undefined;
  }
  return { ...(event === undefined ? {} : { event }), data: data.join('\n') };
}
