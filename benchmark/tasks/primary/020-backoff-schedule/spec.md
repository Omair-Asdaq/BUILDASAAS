# Retry back-off schedule

The snapshot is a TypeScript package (`"type": "module"`). Create `src/backoff.ts` and export:

    export interface BackoffOptions {
      attempts: number;      // how many delays to produce
      baseMs: number;        // the first ceiling
      maxMs: number;         // no ceiling is ever higher than this
      random: () => number;  // returns a number in [0, 1); injected, never Math.random
    }

    export function backoffSchedule(options: BackoffOptions): number[]

The rules:

1. `attempts` and `baseMs` must be integers of at least 1; `maxMs` must be an integer of at least
   `baseMs`. Anything else throws a `RangeError` whose message names the field.
2. For attempt `i` (counting from 0) the ceiling is `min(maxMs, baseMs * 2^i)`.
3. The delay is `Math.floor(random() * (ceiling + 1))` — "full jitter", from 0 up to the ceiling
   inclusive.
4. `random` is called exactly once per attempt, in order, and never otherwise. The result has
   `attempts` entries.
