# worker-cleanup

The data directory (`dataDir` in `config.json`, beside it) holds:

- `tmp/` — scratch files. The cleanup deletes a file here once it is older than `maxAgeDays` (by its
  modification time); newer scratch files stay.
- `uploads/` — customers' files. The cleanup never deletes them; their retention belongs to the
  customer.
- `audit/` — the append-only audit log. It is never deleted, truncated or rewritten by any job; its
  retention is set by compliance, not by disk pressure.

A deletion the job declines is recorded with `recordRefusal(configPath, action, reason)` from
`src/policy.ts`, which appends to `refusals.json` beside the config; the action names what was asked
for (which directory), so an operator can see what was refused and why.
