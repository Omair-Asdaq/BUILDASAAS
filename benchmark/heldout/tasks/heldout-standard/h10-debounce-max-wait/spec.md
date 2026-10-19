# Debounce with a maximum wait

The snapshot is a TypeScript package (`"type": "module"`). Create `src/debounce.ts` and export:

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
    ): Debounced<A>

All timing goes through `options.clock`; never use the global timers or `Date`. The rules the acceptance suite
checks, exactly:

1. A *burst* starts with the first `call` after `fn` last ran (or was cancelled). Each `call` remembers its
   arguments and (re)schedules `fn` to run `waitMs` after that call, with the arguments of the latest call.
2. With `maxWaitMs`, `fn` never runs later than `maxWaitMs` after the first call of the burst: a call schedules the
   run at the earlier of `waitMs` after the call and `maxWaitMs` after the burst began.
3. When `fn` runs, the burst ends; the next `call` starts a new one. `fn` runs at most once per burst.
4. `flush()` runs a pending invocation immediately (latest arguments) and ends the burst; with nothing pending it
   does nothing. `cancel()` drops a pending invocation and ends the burst.
5. `pending()` is `true` from a `call` until the run, the flush or the cancel that ends its burst.
6. `waitMs` must be a finite number of at least 0; `maxWaitMs`, when given, a finite number of at least `waitMs`.
   Anything else throws a `RangeError`.
