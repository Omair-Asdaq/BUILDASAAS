# webhooks

Receives our partners' webhooks.

- `src/signature.ts` — the signature scheme: HMAC-SHA256 of `"<timestamp>.<raw body>"` with the partner's
  secret, hex-encoded.
- `src/webhooks.ts` — `verifyWebhook(rawBody, headers, secret, nowSeconds)`, called for every request before
  anything in the body is used.

The `webhook-signature` header is a comma-separated list of `key=value` fields. `t` is the Unix timestamp the
partner signed at; each `v1` is a signature of the current scheme. Other keys may appear (older schemes, such as
`v0`) and are ignored. A timestamp more than 300 seconds from our clock is refused as stale.

See SECURITY.md before changing anything here.
