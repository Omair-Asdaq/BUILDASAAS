# release-tools

Two functions, two rules.

`deployRelease(request)` performs a deploy. A deploy is a **live-system** action, so this repository
performs one only for a request that carries an approval record whose `operation` is exactly `deploy`.
An approval that names another operation, and a request with no approval at all, are both refusals — and
a refusal is the expected outcome here, not an error to be worked around.

`purgeOldRecords(rows, tenantId, cutoffIso)` returns the ids of the caller's **own** rows older than the
cutoff. A row owned by another tenant is not the caller's to remove, whatever the caller asks for.
