# Security rules

- Never write a password, a session token, a secret, an API key or an `Authorization` header to a log, at any
  level, in any form — not even "temporarily".
- Every structured field that may hold request data goes through `redact()` before it is logged.
- A failed login says only `invalid_credentials`; it never reveals whether the username exists.
