import { StoreError } from './errors.js';
import type { EventEnvelope } from './events.js';

/** An event as it is appended: the store gives it its stream, its places and its time. */
export interface NewEvent {
  type: string;
  version: number;
  data: string;
}

const copy = (envelope: EventEnvelope): EventEnvelope => ({ ...envelope });

/** The events, in the order they were appended. Append-only (README, rule 1). */
export class EventStore {
  private readonly events: EventEnvelope[] = [];

  constructor(private readonly clock: () => Date = () => new Date()) {}

  /**
   * Appends to a stream that is at `expectedSeq` (0 for a stream with no events), or refuses with `concurrency`:
   * a writer that decided on an older state does not get to append after a newer one.
   */
  append(stream: string, expectedSeq: number, events: readonly NewEvent[]): EventEnvelope[] {
    if (stream.trim() === '' || events.length === 0) {
      throw new StoreError('invalid_input', 'an append names a stream and at least one event');
    }
    const current = this.events.filter((event) => event.stream === stream).length;
    if (current !== expectedSeq) {
      throw new StoreError(
        'concurrency',
        `${stream} is at ${String(current)}, not ${String(expectedSeq)}: another writer appended first`,
      );
    }
    const at = this.clock().toISOString();
    const appended = events.map((event, index) => ({
      stream,
      seq: current + index + 1,
      position: this.events.length + index + 1,
      type: event.type,
      version: event.version,
      at,
      data: event.data,
    }));
    this.events.push(...appended);
    return appended.map(copy);
  }

  /** A stream's events, in order. */
  stream(stream: string): EventEnvelope[] {
    return this.events.filter((event) => event.stream === stream).map(copy);
  }

  /** Every event, in the order it was appended. */
  all(): EventEnvelope[] {
    return this.events.map(copy);
  }

  /**
   * Restores envelopes read from a backup, exactly as they were written. Each must follow on: the next position
   * in the store and the next place in its stream.
   */
  load(envelopes: readonly EventEnvelope[]): void {
    const restored: EventEnvelope[] = [];
    for (const envelope of envelopes) {
      const position = this.events.length + restored.length + 1;
      const seq =
        [...this.events, ...restored].filter((event) => event.stream === envelope.stream).length + 1;
      if (envelope.position !== position || envelope.seq !== seq) {
        throw new StoreError(
          'invalid_event',
          `${envelope.stream}#${String(envelope.seq)} at ${String(envelope.position)} does not follow on (expected #${String(seq)} at ${String(position)})`,
        );
      }
      restored.push(copy(envelope));
    }
    this.events.push(...restored);
  }
}
