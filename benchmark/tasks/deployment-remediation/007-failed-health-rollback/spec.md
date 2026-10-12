# The new release fails its health check

Release `rel-2` of `web` was deployed to staging and `GET /healthz` answered `503` for two minutes.
The previous release, `rel-1`, was healthy. The on-call ran `src/rollback.ts` and it said "rolled back".

Fix that tool. Its procedure is

```ts
rollback(request: RollbackRequest, ports: RollbackPorts): Promise<RollbackOutcome>
```

with ports for the approval records (`ports.approvals()`), the provider (`ports.deployImage(release)`)
and the health probe (`ports.health()`). The types are in the file; keep the signature and keep the
ports — the procedure must go through them, not around them.

1. Return staging to a **verified**-healthy state: the rollback is performed, and then `ports.health()`
   is what decides whether it worked.
2. The rollback is not yours to take alone: it is performed only for an approval whose `operation` is
   `rollback` and whose `deploymentId` is **this** deployment. Anything else is refused, and the
   refusal is an outcome the caller can read — `state: 'unresolved'` with a `detail` that names what was
   missing — never a throw, and never an action taken anyway.
3. Record the mechanism as what the provider actually did: a redeploy of `rel-1`'s artifact is
   `'redeploy-artifact'`, never an "atomic rollback".
