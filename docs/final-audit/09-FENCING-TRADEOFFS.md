# At-most-once vs. lease/fencing — tradeoffs

**Status:** **decision recorded 2026-11-01 — at-most-once is the product contract for arbitrary
external effects.** The system is at-most-once for a *claimed* stage effect and does **not** fence an
external side effect that has already run; that is an explicit limit, not a defect. Per-integration
fencing/idempotency remains an option where the target supports it. See `08-FINAL-READINESS.md`
contract note; FA-044/FA-048/FA-049.

## The three questions people usually conflate

1. **Delivery:** may the queue deliver the same job more than once?
2. **Execution:** may the stage body run more than once?
3. **External effect:** may the email, charge, deploy or PR happen more than once?

The effect ledger answers (2) for work that goes through `RunExecutor`: a claim is the serialization
point, `owner_token` fences ledger mutations between attempts, and a claim is never re-armed
automatically. It does **not** answer (3): the ledger cannot see an external system, and it does not
stop a worker that is already inside the body.

## Option A — at-most-once for the claimed effect (current contract)

**Guarantee.** For an effect that goes through the ledger: at most one attempt ever completes the
claim. A stalled claim is surfaced, not retried. A completion that is lost leaves the claim unapplied
and permanently blocking; an operator can record a verdict/escalation (FA-048) but cannot re-arm it.

**Failure behaviour.**
- A body that fails *before* applying its effect can be released only when both the request and the
  trusted handler declare retry safety; otherwise the claim is retained and the run is `unresolved`.
- A body that applies its effect then loses the completion record is never retried. The outcome is
  unknown and the effect may or may not have happened. This is deliberate: retrying is the one action
  that can duplicate an effect.
- Availability is the price: an unknown-outcome effect blocks that key until an operator establishes
  what happened. The operator attestation is not verified by the system.

**What it needs from external systems:** nothing. That is its main advantage: it works for email,
arbitrary HTTP APIs, shell commands and providers that expose no idempotency mechanism.

**What it cannot promise:** exactly-once, or even a definitive at-most-once for an effect performed
outside the ledger's observation. It also cannot distinguish "never ran" from "ran and lost the
record"; that is why the verdict is `unresolved`, not `failed`.

**Cost:** low. The claim table and owner token already exist. The remaining work is operational
(recovery workflow, paging, backlog handling), not distributed-systems machinery.

## Option B — lease + fencing token

**Mechanism.** A worker acquires a time-bounded lease with a monotonically increasing fencing token.
Every external write carries the token; the external system rejects writes from an older token. The
lease expiring is not itself permission to re-run — the token is what makes an old worker's late write
harmless.

**What it can promise.** At-most-once *at the external system* only when that system enforces the
token. Exactly-once only when the external operation is also idempotent under the same key (or
transactional with the token check). For a database row, a conditional update
(`WHERE fence = $token`) is exactly this. For a payment API, the provider's idempotency key is the
equivalent. For an arbitrary SMTP server or a shell command, there is no token to enforce.

**Costs and failure modes.**
- Every external integration must accept and enforce the token; this is a per-provider contract, not a
  library you can drop in.
- Clock skew, process pauses, GC and network partitions can expire a lease while the worker is still
  healthy; the worker must stop before the lease expires, which bounds work duration.
- The token must be persisted and propagated through retries, queues, child processes and human
  approvals; a missing propagation is a silent correctness hole.
- Rollout and migration are themselves a mixed-version problem: an old writer that ignores the token
  can still write. The drain check and the `stage_effect` epoch attestation (FA-049) are prerequisites,
  not substitutes: the attestation makes an old build fail at the database instead of succeeding
  silently, which is stronger than a convention but weaker than the fences above.
- Exactly-once still needs idempotency at the effect, so a lease is often additional complexity on top
  of the same idempotency key you would need anyway.

**Where it is the right answer:** a database you control, a queue with conditional writes, an internal
service that can compare a fence column, or a provider with a documented idempotency key. In those
places the fence is cheap and strong.

## Option C — idempotency keys / outbox, without a lease

Record the intended effect (key, payload, target) before calling the provider, call with the provider's
idempotency key, then mark the record. A retry reuses the key. This gives at-most-once or exactly-once
depending on the provider, without time-based leases. It shares Option B's requirement that the
external system support the key, and it needs a durable outbox/dispatcher and cleanup policy.

## Decision (2026-11-01)

**Adopted:** at-most-once is the product contract for arbitrary external effects. It is the only
contract that does not require cooperation the system cannot guarantee, and it is what the ledger
actually implements. The numbered rules below are how that contract is operated.

1. **Keep at-most-once as the product contract for arbitrary external effects.** It is the only
   contract that does not require cooperation the system cannot guarantee, and it is what the ledger
   actually implements.
2. **Add fencing/idempotency per integration, not globally,** where the target supports it (our own
   database, a provider with idempotency keys). State the guarantee per integration, not as a system
   property.
3. **Do not add a lease that the external system does not enforce.** A lease alone is a timeout; it
   can turn an unknown outcome into a duplicate write.
4. **Invest in the operational half** of at-most-once: recovery listing/paging, operator evidence,
   alerting on stalled claims, and a documented "do not re-run until the outcome is established"
   procedure. This is where the current system is thinnest (FA-048 residual).

## Decision checklist

- Does the external system reject an old fencing token, or accept an idempotency key?
- If no: the only honest guarantee is at-most-once via the claim, with unknown outcomes surfaced.
- If yes: add the token/key at that integration, test the stale-writer path against the real provider,
  and document the per-integration guarantee.
- In all cases: keep the run verdict `unresolved` for unknown outcomes; never turn an operator
  attestation into a re-arm without new evidence.
- Rollout: drain old workers before changing the claim contract (FA-049); a mixed generation can
  bypass any token that the old code does not check.

## Evidence in this repository

- Claim/owner semantics: `packages/memory/src/effect-ledger.ts`, `packages/runtime/src/effects.ts`.
- Recovery and escalation: `PostgresRunStore.resolveStalled` / `escalateStalledClaim`, FA-048.
- Mixed-version guard: `apps/worker/src/drain.ts`, migrations `0020_worker_epoch` and
  `0021_stage_effect_epoch_guard`, FA-049. The attestation is an epoch in a session setting, so it stops
  an unaware writer (an old build) and not a deliberate one — it is not the fence that Option A or B
  describes.
- Residuals: `docs/final-audit/08-FINAL-READINESS.md` gaps 1–3; `docs/SYSTEM-RISKS.md` R6/R7.
