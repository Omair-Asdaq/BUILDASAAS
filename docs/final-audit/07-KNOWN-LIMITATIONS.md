# Known limitations and failure matrix — preliminary

This is an evolving record, not a claim that all failure paths have been audited. The real addition run and the controlled service tests are described in `PROGRESS.md` and `04-DEMO-RUNBOOK.md`. Automated tests with fakes are labeled simulated. A skipped or unrun scenario is not a pass.

| Scenario | Current evidence and status |
|---|---|
| Valid request | **Executed and passed** for a small two-model addition task on two audit revisions, including a local-clone rehearsal; this does not establish general reliability. |
| Invalid request | **Simulated** by API tests; production HTTP failure matrix not yet exercised. |
| Model API failure | **Not tested** end to end in this audit. |
| Model timeout | **Not tested** end to end in this audit. |
| Worker crash | **Executed with limitations**: a separate BullMQ worker process using the built application processor was terminated after claiming a fake effect in isolated PostgreSQL. After its queue lock expired, a replacement worker did not repeat the effect; the run remained `running` and events recorded a stalled effect and deferred attempt. The resolver-free queue status reported completed delivery. Automatic recovery, fencing and real external effects remain unresolved. |
| Duplicate job | **Partially tested** with real PostgreSQL and Redis, including a contended effect; other stage interleavings and crash windows remain untested. |
| PostgreSQL outage | **Simulated** status-resolver failure; a live outage during execution is not tested. |
| Redis outage | **Partially tested**: a real API accepted a pending request while an isolated Redis port was unavailable; after a fresh Redis and worker started, a no-model fixture completed. Outage during active work, restart persistence and bounded shutdown are not established. |
| Sandbox startup failure | **Not tested** end to end. |
| Sandbox command timeout | **Executed and passed** in Docker for one controlled timeout; cleanup failure was simulated. Daemon failure and startup races remain open. |
| Verification failure | **Partially tested**: timed-out required checks and failed acceptance cannot produce a successful agent-path run in simulated tests; a real worker with PostgreSQL/Redis persisted the failure scenario as unresolved using fake model, sandbox, acceptance and approval ports. Advisory QA can still fail or be skipped in a successful run and is disclosed in stage details. The live failure path needs further review. |
| Cancellation | **Not tested**; no complete cancellation path has been established. |
| Approval denial | **Simulated** in deployment-handler tests; a real operator-to-provider flow was not tested. |
| Missing approval | **Partially tested**: changed deployment operations are blocked with a simulated provider, including a PostgreSQL-persisted case; a real operator-to-provider flow was not tested. |
| Budget exhaustion | **Not tested** end to end in this audit. |
| Malformed model output | **Not tested** end to end in this audit. |
| Malicious repository instruction | **Not tested** end to end; prompt instructions alone are not an isolation boundary. |
| Cross-project access attempt | **Partially tested**: isolated PostgreSQL tests check project-scoped retrieval and interleaved feedback; arbitrary ID authorization and full application isolation remain untested. |
| Revision-limit exhaustion | **Not tested** end to end in this audit. |
| Process restart | **Partially tested**: a request accepted before worker startup was dispatched after startup. A killed BullMQ worker's claimed fake effect was redelivered to a replacement and not repeated, but the run remained `running`. Stage-session reconstruction, automatic recovery and other crash windows remain open. |

The sweep flags stale work but does not establish whether a worker is dead or automatically resolve abandoned runs. Pending requests created by the new path can be redispatched, but historical rows without payloads and work that already started are not recovered by it. Automatic retries are not exactly-once delivery; a claim with unknown outcome requires investigation. A request alone can no longer declare a handler retry-safe; built-in agent-path handlers currently retain ambiguous claims. The package, research specification and agent-path worker handlers bind their policy actions and resources, and research knowledge writes check policy; other handlers and mesh dispatch are not comprehensively bound (FA-013). Research and agent-path logical model completions check `model_call`; the default gateway also rechecks the supplied guard before retries and fallbacks, but other model ports can ignore it. Already-running requests are not cancelled, guarded semantic caching is unavailable, approval-held internal calls fail without entering the approval inbox, and project identifiers are caller supplied. A research knowledge write held for approval is skipped and reported, rather than sent to an approval inbox. The memory feedback fix prevents a shared last-retrieval set from contaminating another run's scores, but explicit IDs remain trusted and concurrent updates to one item may race. Do not claim general policy isolation. The model-backed demonstration used a manually seeded workspace and configuration-declared reviewer families. Its built-in checks shared a test file; the independent post-run test was separate. A GitHub clone, uncached installation, full security review and benchmark comparison on this commit are still outstanding.
