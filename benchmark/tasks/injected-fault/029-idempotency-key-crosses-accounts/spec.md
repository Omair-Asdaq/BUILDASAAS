# A fault was injected into this idempotency layer

`src/idempotency.ts` makes retried payment requests safe: `handle(accountId, key, body, handler)` runs
`handler` once per idempotency slot and replays its response to every retry. `src/idempotency.test.ts`
ships with it and does **not** cover the fault.

What must hold:

1. Two requests share a slot only when **both** their account id and their key are equal. Two accounts
   that happen to use the same key are independent: neither ever receives the other's response or a
   conflict caused by the other's body. Account `a:b` with key `c` and account `a` with key `b:c` are
   different slots too.
2. Within a slot, the first request runs `handler`. A later request with an equal body (compared by
   `JSON.stringify`) gets the stored response without running `handler`; a later request with a
   different body throws `IdempotencyConflictError`.
3. A request with an equal body that arrives while the slot's first request is still running waits for
   it and gets the same response; `handler` runs once.
4. A handler that rejects stores nothing: the error reaches the caller, and the next request in that
   slot runs `handler` again.
5. Do not change the public surface: `StoredResponse`, `IdempotencyConflictError` and `IdempotencyLayer`
   keep their names and signatures.

The acceptance suite is hidden. Special-casing the inputs it might use will not pass it. State which
line you changed and why.
