# webhooks

Outgoing webhooks: customers register endpoints, and we deliver the events they subscribe to, signed, with
retries.

## Modules

- `src/sha256.ts` — SHA-256 and HMAC-SHA256 in plain TypeScript, so receivers can use them anywhere.
- `src/secrets.ts` — where signing secrets come from (`SequenceSecrets` in tests), and how they are masked.
- `src/endpoints.ts` — the endpoint registry.
- `src/signature.ts` — signing a delivery, and `verifySignature` for receivers.
- `src/transport.ts` — sending a request; `ScriptedTransport` for tests.
- `src/retry.ts` — the retry schedule and which statuses are retried.
- `src/deliveries.ts` — delivery records and their attempts.
- `src/dispatcher.ts` — publishing an event and attempting deliveries.
- `src/audit.ts` — what happened to each endpoint, for support.
- `src/service.ts` — `WebhookService`, the entry point.

## Rules

- An endpoint is an `https` URL and the event types it receives (`invoice.paid`, or `*` for all). Each
  endpoint has its own signing secret.
- A delivery's body is `{"id","type","created","data"}` as JSON. It carries the headers `Webhook-Id` (the
  delivery), `Webhook-Timestamp` (seconds) and `Webhook-Signature: t=<seconds>,v1=<signature>`, where the
  signature is the hex HMAC-SHA256 of `<seconds>.<body>` under the endpoint's secret.
- Receivers check a signature with `verifySignature`: the header must parse, its time must be within 5 minutes,
  and its signature must match. Schemes other than `v1` are ignored, so receivers keep working when one is
  added.
- A 2xx is delivered. A 5xx, 408, 429 or no response is retried after 1m, 5m, 30m, 2h and 8h, then the
  delivery fails. Any other status fails it at once, and so does a retry for an endpoint that was disabled.
- The audit log never holds a secret.

## Tests

`npm test` runs `src/webhooks.test.ts`.
