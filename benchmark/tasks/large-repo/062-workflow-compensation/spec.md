# A failed workflow leaves its earlier steps done

`snapshot/` is `flowcraft`, a durable workflow engine: workflow definitions built from task and wait steps,
a handler registry, input mapping between steps, retries with backoff timers on a clock, signals, a store
that an engine can be rebuilt from, an event history, metrics and queries. It has its own suite
(`npm test`), and its README describes how instances move through their steps.

When a step fails for good, the workflow fails, and the steps that already completed stay done: the hotel
stays booked when the flight cannot be. A workflow must be able to undo them.

What must hold after your change:

1. **Declaring a compensation.** A task step may name a `compensate` handler, and a `compensationRetry`
   policy; without one, its compensation is retried under the policy the step itself runs under. The
   builder's `task()` options accept both. Registering a definition whose compensation handler is not
   registered is refused with a `WorkflowError` coded `unknown_handler`, like a step handler; an invalid
   `compensationRetry` is refused as `invalid_definition`, like an invalid step policy. A definition read
   back from its JSON form (`definitionFromJson`) keeps both.
2. **When compensation happens.** When a step fails for good (its retries are exhausted, or its error is
   non-retryable), and at least one completed step of the instance declares a compensation, the instance
   compensates instead of failing. When no completed step declares one, it fails exactly as before.
3. **Order and input.** Compensations run one at a time, for the completed steps that declare one, in the
   reverse of the order those steps completed. A compensation handler is called with
   `{ input, output, reason }`: the step's own input and output, and the failure's message (or
   `'cancelled'`). Its context is the step's, with `attempt` counting compensation attempts from 1.
4. **Retries.** A compensation that throws is retried under its policy with the same backoff timers a step
   uses: the next attempt runs when the clock reaches it, never at once. A non-retryable error, or the last
   allowed attempt failing, makes the compensation fail.
5. **Statuses.** While compensations run, the instance's status is `'compensating'`. When they all succeed
   it is `'compensated'` after a failure, or `'cancelled'` after a cancel. When one fails, the instance
   stops there, the compensations after it in the order are not run, and its status is
   `'compensation_failed'`. `'compensated'` and `'compensation_failed'` are finished statuses
   (`isFinished`), `'compensating'` is not, and `countByStatus` counts all three.
6. **Cancelling.** `cancel()` on a running or waiting instance compensates the same way, with reason
   `'cancelled'`, and an instance with nothing to compensate is cancelled as before. Cancelling an instance
   that is compensating, or that has finished, is refused as `not_cancellable`.
7. **History.** The instance's history records, in this order: `workflow.compensating` with
   `{ reason, failedStep }` (`failedStep` is `null` for a cancel); then, for each completed step, newest
   first, either `compensation.skipped` with `{ step }` when it declares no compensation, or its
   compensation's attempts: `compensation.started` for each attempt, `compensation.retrying` after each
   attempt that will be retried, then `compensation.completed` or `compensation.failed`, each of these with
   `{ step, attempt }`; then exactly one of `workflow.compensated`, `workflow.cancelled` or
   `workflow.compensation_failed`.
8. **The summary.** `instance.compensation` is `null` until compensation begins, then
   `{ reason, failedStep, compensated, skipped, failed }`: the steps compensated and skipped so far, in the
   order they were handled, and the step whose compensation failed, or `null`.
9. **Durability.** Compensation progress is saved with the instance. An engine built over the same store
   continues a compensation where it stopped, and never runs a compensation that already completed again.
10. **Metrics.** Each compensation that completes adds 1 to `compensations.completed`, each that fails adds 1
    to `compensations.failed`, and each instance that ends `'compensated'` adds 1 to
    `workflows.compensated`.
11. **Replay.** `replay()` of an instance's history gives the instance's status in each of these cases, and
    `verify()` finds no discrepancy between a compensated, compensation-failed or compensated-then-cancelled
    instance and its history.

Everything else holds as before: workflows without compensations run, retry, wait, fail and cancel as they
do today, and the existing suite passes.
