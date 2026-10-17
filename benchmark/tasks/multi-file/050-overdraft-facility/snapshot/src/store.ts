import { LedgerError } from './errors.js';
import type { LedgerEvent, StoredEvent } from './events.js';

export type Subscriber = (stored: StoredEvent) => void;

/** Streams of events, each appended at an expected version so a concurrent change is refused, not lost. */
export class EventStore {
  private readonly streams = new Map<string, StoredEvent[]>();
  private readonly log: StoredEvent[] = [];
  private readonly subscribers: Subscriber[] = [];

  /** Appends `events` to `stream`, which must be at `expectedVersion`; subscribers see each in order. */
  append(stream: string, events: readonly LedgerEvent[], expectedVersion: number): StoredEvent[] {
    const existing = this.streams.get(stream) ?? [];
    if (existing.length !== expectedVersion) {
      throw new LedgerError(
        'concurrent_change',
        `stream ${stream} is at version ${String(existing.length)}, not ${String(expectedVersion)}`,
      );
    }
    const stored = events.map((event, index) => ({
      stream,
      version: expectedVersion + index + 1,
      position: this.log.length + index + 1,
      event,
    }));
    this.streams.set(stream, [...existing, ...stored]);
    this.log.push(...stored);
    for (const event of stored) {
      for (const subscriber of this.subscribers) {
        subscriber(event);
      }
    }
    return stored;
  }

  load(stream: string): StoredEvent[] {
    return [...(this.streams.get(stream) ?? [])];
  }

  /** Every event, in the order it was appended. */
  all(): StoredEvent[] {
    return [...this.log];
  }

  streamIds(): string[] {
    return [...this.streams.keys()];
  }

  subscribe(subscriber: Subscriber): void {
    this.subscribers.push(subscriber);
  }
}
