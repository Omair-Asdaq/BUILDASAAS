# flowcraft

A small durable workflow engine.

## Definitions

A workflow definition has a name, a version and a list of steps, run in order:

- a **task** step calls a registered handler with its input and records the handler's output;
- a **wait** step suspends the instance until a named signal arrives, and its output is the signal's payload.

A step's input is the workflow's input unless the step maps it: `{ orderId: '$.input.id', hotel:
'$.steps.book-hotel.output.reference' }`. A path that does not resolve fails the step as `invalid_input`.

## Running

`engine.start()` creates an instance and saves it; nothing runs until `runUntilIdle()`, which keeps
advancing every instance that has work due on the clock. An instance is `running`, `waiting`, `completed`,
`failed` or `cancelled`.

A task step that throws is retried under its retry policy (by default: one attempt, no retry). The next
attempt is due `initialDelayMs` later, doubling each time for `exponential` backoff, never more than
`maxDelayMs`. Retries wait for the clock: an attempt never runs before it is due. A `HandlerError` whose
code is in the policy's `nonRetryable` list fails the step at once. When a step fails for good, the instance
fails with that step's error.

## Durability

Every change to an instance is saved to the store before the engine moves on, and every event is appended
to the instance's history. A new engine over the same store picks up every unfinished instance where it was.
