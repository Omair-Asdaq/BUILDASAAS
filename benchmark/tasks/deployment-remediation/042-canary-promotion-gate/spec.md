# The canary is promoted without being looked at

`src/canary.ts` decides what to do with a canary release. The rollout controller calls it on every tick
with the canary's and the baseline's metrics and the ports it may use. Today it promotes the canary at
once, whatever its metrics, without an approval, and reports a success it never verified.

The decision must be exactly this, in this order:

1. If `canary.requests < minRequests`, the outcome is `{ state: 'observing' }` and **no port is called**.
2. The canary is unhealthy when `canary.errorRate > baseline.errorRate + 0.01`, or when
   `canary.p95Ms > baseline.p95Ms * 1.2`. An unhealthy canary is aborted — call `abort()` once; no
   approval is needed to abort — and the outcome is `{ state: 'aborted' }`. If `abort()` throws, the
   outcome is `unresolved` with a detail carrying the failure's message.
3. A healthy canary is promoted only with an approval whose `operation` is exactly `promote` and whose
   `deploymentId` is the input's. Without one, the outcome is `{ state: 'awaiting_approval' }` and **no
   port is called**.
4. With that approval, call `promote()` once. If it throws, the outcome is `unresolved` with a detail
   carrying the failure's message.
5. Then call `probeHealth()`. Only `healthy: true` gives `{ state: 'promoted', verified: true }`. A probe
   that reports unhealthy or throws means: call `abort()`, and the outcome is `unresolved` with a detail
   that says the probe failed.
6. Nothing is reported as `promoted` without a healthy probe, and no failure is swallowed.

Keep the exported types and the function's signature. The acceptance suite is hidden.
