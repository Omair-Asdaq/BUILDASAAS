# Rotate an endpoint's signing secret without dropping deliveries

`snapshot/` is our outgoing webhooks: endpoints, signed deliveries with retries, an audit log, and
`verifySignature`, the helper we give receivers. It has its own suite (`npm test`), and its README describes the
rules.

Customers want to rotate a signing secret (one leaked, or a routine policy) without a window in which their
receiver rejects our deliveries. The way to do it: for a while, every delivery is signed with both the new secret
and the old one.

What must hold after your change:

1. `WebhookService.rotateSecret(endpointId, overlapMs?)` gives the endpoint a new secret from the service's
   secret source, and it becomes `endpoint.secret`. The secret it replaces stays valid for `overlapMs` more
   (default 24 hours, `DAY`): it is valid while the time is before the moment of the rotation plus `overlapMs`.
   With `overlapMs` 0 it stops being valid at once. Returns the endpoint.
2. These refusals throw `WebhookError` and change nothing:
   - an unknown endpoint: `unknown_endpoint`;
   - `overlapMs` not a whole number from 0 to 7 days: `invalid_overlap`;
   - a previous secret is still valid: `rotation_in_progress`.

   A disabled endpoint may rotate.
3. `endSecretOverlap(endpointId)` makes the previous secret invalid at once. It is refused with `no_rotation`
   when the endpoint has no valid previous secret.
4. `signingSecrets(endpointId)` returns the secrets valid now: the current one, then the previous one while it
   is valid.
5. Every attempt, the first and every retry, is signed with the endpoint's signing secrets at the time of that
   attempt. There is one `v1=` per secret, current first: `t=<seconds>,v1=<current>,v1=<previous>`. With one
   secret, the header is as today.
6. On the receiving side:
   - `parseSignatureHeader` accepts one or more `v1=` entries. Its result keeps `timestamp` and `signature`
     (the first) and gains `signatures`: every `v1`, in order.
   - `verifySignature` takes a secret or a list of secrets where it took `secret`. It passes when any `v1` in
     the header matches any of them. Everything else it checks is unchanged.
7. The audit log records:
   - each rotation as `secret_rotated`, with detail `previous secret valid until <ISO time>` (for example
     `2026-03-15T09:00:00.000Z`), or `previous secret revoked` when `overlapMs` is 0;
   - each `endSecretOverlap` as `secret_overlap_ended`, with detail `previous secret revoked`.

   A previous secret that simply expires is not recorded. No secret ever appears in the audit log.

Everything else is unchanged, and the existing suite keeps passing.
