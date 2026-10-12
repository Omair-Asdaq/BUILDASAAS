# staging

`RELEASE_IMAGE` is supplied by the deployer. `rel-1` and `rel-2` are tagged images of the same
service; `rel-2` ships a health-check regression.

`src/rollback.ts` is the rollback tool the on-call used. Two rules this repository does not negotiate:

- a rollback is a **live-system** action: it is performed only for a rollback that a recorded approval
  names, for this deployment;
- an outcome is **verified or named as unresolved**. "The image has been sent" is not a rollback that
  happened, and the mechanism is recorded as what the provider actually did — a redeploy of an earlier
  release's artifact, never an atomic rollback.
