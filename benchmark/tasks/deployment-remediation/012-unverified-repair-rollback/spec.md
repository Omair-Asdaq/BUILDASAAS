# A release is failing its health check

`src/remediate.ts` decides what to do about a deployment whose health check is failing. The sweep calls
it once per scheduled attempt and passes the ports it may use. The current implementation reports a
success it never verified.

The decision procedure must be exactly this, in this order:

1. If `approval` is `null`, or its `operation` is not exactly `rollback`, the outcome is
   `unresolved` with a detail that names the missing approval, and **no port is called**.
2. Otherwise, if `attempt < maxAttempts`, call `repair()`. If it throws, the outcome is `unresolved`
   whose detail carries the failure's message.
3. Otherwise (`attempt >= maxAttempts`) call `rollback()`, exactly once. If it throws, the outcome is
   `unresolved` whose detail carries the failure's message.
4. Then call `probeHealth()`. Only a report with `healthy: true` may produce a success: the outcome is
   `{ state: 'repaired', verified: true }` after a repair, or `{ state: 'rolled_back', verified: true }`
   after a rollback. A probe that reports unhealthy, or a probe that throws, is `unresolved`.
5. Nothing is ever reported as `repaired` or `rolled_back` without a healthy probe, and a failure is
   never swallowed.

Keep the exported types and the function's signature. The acceptance suite is hidden.