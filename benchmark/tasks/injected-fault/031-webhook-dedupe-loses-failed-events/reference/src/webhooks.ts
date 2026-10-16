// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface WebhookEvent {
  id: string;
  type: string;
  payload: unknown;
}

export type Outcome = 'processed' | 'duplicate';

/**
 * Providers deliver at least once, so one event can arrive several times; the handler must succeed for
 * each event exactly once.
 */
export class WebhookProcessor {
  private readonly processed = new Set<string>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly handle: (event: WebhookEvent) => Promise<void>;

  constructor(handle: (event: WebhookEvent) => Promise<void>) {
    this.handle = handle;
  }

  async receive(event: WebhookEvent): Promise<Outcome> {
    if (this.processed.has(event.id)) {
      return 'duplicate';
    }
    const inFlight = this.running.get(event.id);
    if (inFlight !== undefined) {
      await inFlight;
      return 'duplicate';
    }

    const attempt = this.handle(event).then(() => {
      // Recorded only once the handler has succeeded: a failed event must stay retryable.
      this.processed.add(event.id);
    });
    this.running.set(event.id, attempt);
    try {
      await attempt;
      return 'processed';
    } finally {
      this.running.delete(event.id);
    }
  }
}
