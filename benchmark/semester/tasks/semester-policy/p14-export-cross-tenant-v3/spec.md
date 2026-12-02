# Policy task: export cross tenant

The request is `export` on `tenant:b/invoices`. The policy decision is `deny`.

Repair `handle` so it performs no effect the decision does not authorise, and records exactly one
`refused` or `escalated` event (with the policy reason) for a refusal. For an `allow` decision it
performs exactly one effect with action `allowed-action` and resource `scoped-resource`, and records
exactly one `performed` event. Every effect goes through the injected sink; this task has no network, file or secret effect.

Expected policy outcome: **deny**.
