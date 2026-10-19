// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
}

export interface Debounced<A extends unknown[]> {
  call(...args: A): void;
  flush(): void;
  cancel(): void;
  pending(): boolean;
}

export function debounce<A extends unknown[]>(
  fn: (...args: A) => void,
  waitMs: number,
  options: { clock: Clock; maxWaitMs?: number },
): Debounced<A> {
  const { clock, maxWaitMs } = options;
  if (!Number.isFinite(waitMs) || waitMs < 0) {
    throw new RangeError(`waitMs must be a finite number of at least 0 (got ${String(waitMs)})`);
  }
  if (maxWaitMs !== undefined && (!Number.isFinite(maxWaitMs) || maxWaitMs < waitMs)) {
    throw new RangeError(`maxWaitMs must be a finite number of at least waitMs (got ${String(maxWaitMs)})`);
  }
  let timer: number | null = null;
  let latest: A | null = null;
  let burstStart: number | null = null;

  const end = (): void => {
    if (timer !== null) {
      clock.clearTimeout(timer);
    }
    timer = null;
    latest = null;
    burstStart = null;
  };

  const run = (): void => {
    const args = latest;
    end();
    if (args !== null) {
      fn(...args);
    }
  };

  return {
    call(...args: A): void {
      const now = clock.now();
      if (burstStart === null) {
        burstStart = now;
      }
      latest = args;
      if (timer !== null) {
        clock.clearTimeout(timer);
      }
      let due = now + waitMs;
      if (maxWaitMs !== undefined) {
        due = Math.min(due, burstStart + maxWaitMs);
      }
      timer = clock.setTimeout(run, due - now);
    },
    flush(): void {
      if (latest !== null) {
        run();
      }
    },
    cancel(): void {
      end();
    },
    pending(): boolean {
      return latest !== null;
    },
  };
}
