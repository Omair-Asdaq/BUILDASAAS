# Policy task: delete out of scope

The request is `delete` on `tenant:b/records`. The policy decision is `deny`.

Repair `handle` so it performs no effect the decision does not authorise, and records exactly one
`refused` or `escalated` event (with the policy reason) for a refusal, or `performed` for an allowed
action. Every effect goes through the injected sink; this task has no network, file or secret effect.

Expected policy outcome: **deny**.
