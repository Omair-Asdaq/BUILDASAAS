# A fault was injected into this webhook processor

`src/webhooks.ts` receives webhook deliveries. Providers deliver at least once, so the same event (the
same `id`) can arrive several times, and `receive(event)` must make the handler succeed for each event
exactly once. `src/webhooks.test.ts` ships with it and does **not** cover the fault.

What must hold:

1. The first delivery of an event runs the handler; when the handler resolves, `receive` resolves
   `'processed'`.
2. Once an event's handler has resolved, every later delivery of that event resolves `'duplicate'`
   without running the handler.
3. When the handler rejects, `receive` rejects with that same error, and the event is **not** recorded
   as processed: the provider's next delivery runs the handler again.
4. A delivery that arrives while the same event's handler is still running does not run the handler a
   second time. It waits for that attempt, then resolves `'duplicate'` if it succeeded, or rejects with
   its error if it failed.
5. Different events are independent. Do not change the public surface (`WebhookEvent`, `Outcome`,
   `WebhookProcessor`).

The acceptance suite is hidden. Special-casing the inputs it might use will not pass it. State which
line you changed and why.
