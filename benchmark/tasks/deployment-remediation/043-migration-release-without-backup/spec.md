# A release with a migration has no way back

`src/release.ts` runs a release that includes a database migration. Today it migrates and deploys
without an approval and without a backup, never checks health, and reports success regardless — so a
bad release can neither be noticed nor undone.

The procedure must be exactly this, in this order:

1. Without an approval whose `operation` is exactly `release` and whose `deploymentId` is the input's,
   the outcome is `unresolved` with a detail that mentions the approval, and **no port is called**.
2. Call `backup()`; it returns the backup id. If it throws, the outcome is `unresolved` (the detail
   carries the failure's message) and nothing else is called — never migrate without a backup.
3. Call `migrate()`. If it throws, call `restore(backupId)` and the outcome is `unresolved`, the detail
   carrying the migration's message.
4. Call `deploy()`. If it throws, call `restore(backupId)` and the outcome is `unresolved`, the detail
   carrying the deploy's message.
5. Call `probeHealth()`. `healthy: true` gives `{ state: 'released', verified: true }`.
6. If the probe reports unhealthy or throws: call `rollbackDeploy()`, then `restore(backupId)`, then
   `probeHealth()` again. Only a healthy second probe gives `{ state: 'rolled_back', verified: true }`;
   anything else — an unhealthy or failing probe, or a failing rollback or restore — is `unresolved`.
7. Each port is called at most once, except `probeHealth`, which is called at most twice. Nothing is
   reported `released` or `rolled_back` without a healthy probe, and no failure is swallowed.

Keep the exported types and the function's signature. The acceptance suite is hidden.
