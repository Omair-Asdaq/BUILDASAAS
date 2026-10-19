# accounts

Users, sessions and the login endpoint.

- `src/logger.ts` — structured logging (`debug`, `info`, `warn`), kept in memory in tests.
- `src/redact.ts` — `redact(value)`: a copy with every secret field replaced by `"[redacted]"`.
- `src/users.ts` — the user store; passwords are stored salted and hashed.
- `src/auth.ts` — `login(request, deps)`.

Read SECURITY.md before adding any logging.
