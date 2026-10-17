export type QueueEventType =
  | 'enqueued'
  | 'claimed'
  | 'completed'
  | 'retried'
  | 'failed'
  | 'lease_expired'
  | 'dead_lettered'
  | 'redriven'
  | 'purged';

export interface QueueEvent {
  readonly type: QueueEventType;
  readonly jobId: string;
  readonly at: number;
  readonly detail: string;
}

export type Listener = (event: QueueEvent) => void;

/** Every event, oldest first, and whoever wants to hear of new ones. */
export class EventLog {
  private readonly events: QueueEvent[] = [];
  private readonly listeners = new Set<Listener>();

  emit(event: QueueEvent): void {
    this.events.push(event);
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /** Every event; only one job's when `jobId` is given. */
  list(jobId?: string): QueueEvent[] {
    return this.events.filter((event) => jobId === undefined || event.jobId === jobId);
  }

  /** Calls `listener` with each new event; returns how to stop. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
