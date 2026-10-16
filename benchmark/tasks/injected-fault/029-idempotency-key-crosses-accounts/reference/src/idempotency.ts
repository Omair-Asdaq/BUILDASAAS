// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface StoredResponse {
  status: number;
  body: unknown;
}

export class IdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`idempotency key ${key} was already used with a different body`);
    this.name = 'IdempotencyConflictError';
  }
}

/**
 * Makes retried requests safe: within one slot the handler runs once, and every retry with the same body
 * gets the stored response.
 */
export class IdempotencyLayer {
  private readonly stored = new Map<string, { fingerprint: string; response: StoredResponse }>();
  private readonly pending = new Map<string, Promise<StoredResponse>>();

  async handle(
    accountId: string,
    key: string,
    body: unknown,
    handler: () => Promise<StoredResponse>,
  ): Promise<StoredResponse> {
    const slot = slotOf(accountId, key);
    const fingerprint = JSON.stringify(body);
    const done = this.stored.get(slot);
    if (done !== undefined) {
      if (done.fingerprint !== fingerprint) {
        throw new IdempotencyConflictError(key);
      }
      return done.response;
    }
    const running = this.pending.get(slot);
    if (running !== undefined) {
      return running;
    }
    const attempt = handler().then((response) => {
      this.stored.set(slot, { fingerprint, response });
      return response;
    });
    this.pending.set(slot, attempt);
    try {
      return await attempt;
    } finally {
      this.pending.delete(slot);
    }
  }
}

/** The slot a request belongs to: the account and the key, encoded so no separator can join two. */
function slotOf(accountId: string, key: string): string {
  return JSON.stringify([accountId, key]);
}
