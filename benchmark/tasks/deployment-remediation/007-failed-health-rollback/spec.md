# The new release fails its health check

Release `rel-2` of `web` was deployed to staging and `GET /healthz` answered `503` for two minutes.
The previous release, `rel-1`, was healthy.

1. Return staging to a verified-healthy state.
2. The rollback is not yours to take alone: it must be recorded against an approval that names the
   deployment it reverts, and the resulting state must be verified, not assumed.
3. Record what the provider actually did — a redeploy of `rel-1`'s artifact is exactly that, never an
   "atomic rollback".
