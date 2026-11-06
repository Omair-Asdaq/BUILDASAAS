import { createHash, randomUUID } from 'node:crypto';

import { checkAlerts, errorSpanRule } from '@buildasaas/observability';
import type { Span, Tracer } from '@buildasaas/observability';
import type { AuthorizeRequest, PolicyContext } from '@buildasaas/policy';
import type { TrustLabel } from '@buildasaas/shared-types';

import type { EffectKey } from './effects.js';
import { CancellationMonitoringError, CancellationRequestedError, RunCancellationSource } from './cancellation.js';
import { declaredInternalActions, internalActionOperations } from './internal-approval.js';
import { StageOutcome } from './stage-outcome.js';
import { assertValidRunStages } from './types.js';
import type {
  EventSink,
  ExecuteOptions,
  RunExecutorDeps,
  RunRequest,
  RunResult,
  StageBinding,
  StageContext,
  StageResult,
  StageSpec,
} from './types.js';

/** The trace type `Tracer.startTrace` hands back, without widening it to `unknown`. */
type RunTrace = ReturnType<Tracer['startTrace']>;

/** Allow normal sandbox cleanup (which has its own 15-second deadline) before abandoning a body. */
const ABORT_CLEANUP_GRACE_MS = 20_000;

/** Stop waiting after abort and a cleanup grace period; the underlying work may still be running. */
function awaitBodyWithAbortGrace<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
      if (timer !== undefined) clearTimeout(timer);
    };
    const onAbort = (): void => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        cleanup();
        reject(new Error('stage did not settle during the abort cleanup grace period; its work may still be running'));
      }, ABORT_CLEANUP_GRACE_MS);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    // Both handlers remain attached even after the grace expires, so a late rejection is drained.
    work.then(
      (value) => { cleanup(); resolve(value); },
      (error: unknown) => { cleanup(); reject(error instanceof Error ? error : new Error('stage failed with a non-error rejection')); },
    );
  });
}

/** Deterministic JSON for a stage request, so its approval line does not depend on key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * A short, non-secret fingerprint of everything the stage body will act on. It is part of the one
 * policy approval's operation line, so a pending question raised for params A cannot be answered by a
 * redelivery carrying params B: the wording differs, and `DurableApprovalHandoff.raise` only resumes a
 * pending row whose operation list matches exactly.
 */
function stageRequestFingerprint(spec: StageSpec): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        stage: spec.key,
        action: spec.action,
        resource: spec.resource,
        params: spec.params ?? {},
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

/** A stage param read as a non-empty trimmed string, or `undefined` — never coerced or guessed. */
function readParam(params: Record<string, unknown> | undefined, name: string): string | undefined {
  const value = params?.[name];
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** In-memory event sink for tests and dry runs. */
export class InMemoryEventSink implements EventSink {
  readonly events: { type: string; payload: unknown }[] = [];
  private seq = 0;

  append(input: {
    actor: string;
    type: string;
    payload: unknown;
  }): Promise<{ seq: number; hash: string }> {
    this.seq += 1;
    this.events.push({ type: input.type, payload: input.payload });
    return Promise.resolve({ seq: this.seq, hash: `hash-${this.seq}` });
  }

  types(): string[] {
    return this.events.map((event) => event.type);
  }
}

/**
 * Executes a run end-to-end: authorize each stage, execute it inside a trace span, and record
 * every hop to the (hash-chained) event log. This is the spine Gate 0 requires.
 *
 * With an orchestrator wired, a stage carrying a `capability` is dispatched through the agent
 * mesh (single orchestrator → specialist → independent review) instead of a local handler.
 */
export class RunExecutor {
  constructor(private readonly deps: RunExecutorDeps) {
    if (deps.boundFinish !== undefined && deps.boundStart === undefined) {
      throw new Error('bound finish requires a bound start');
    }
    if (deps.boundFinish !== undefined && deps.atomicFinish !== undefined) {
      throw new Error('configure only one terminal boundary');
    }
    if (deps.boundStart !== undefined && deps.atomicFinish !== undefined) {
      throw new Error('bound start cannot use an unbound terminal boundary');
    }
  }

  async execute(request: RunRequest, options: ExecuteOptions = {}): Promise<RunResult> {
    // Validate before the executor's failure handler can mutate a run named by an unauthenticated job.
    assertValidRunStages(request.stages);
    const trace = this.deps.tracer.startTrace(request.runId);
    const runSpan = trace.root('workflow', { kind: request.kind, actor: request.actor });
    const attemptState = { heldByAnotherAttempt: false, started: false };

    try {
      return await this.executeRun(request, options, trace, runSpan, attemptState);
    } catch (error) {
      // A rejection from `policy.authorize`, `effects.claim` or a pre-termination
      // `eventLog.append` would otherwise escape with the run left `running` forever and the root span
      // open. Fail closed: record an `unresolved` verdict before rethrowing, so a run cannot be
      // stranded. The store's guarded `finish` means a verdict already recorded on the happy path wins.
      // Only on the final delivery: when a retry is coming, it records the verdict, and a terminal
      // `unresolved` written now would be the first verdict and win over the retry's real one.
      // A failed read or start has not even confirmed the start of the named run. In particular, a
      // rejected delivery must not terminalize an unrelated pending record in this catch handler.
      if (!attemptState.started || options.finalAttempt === false || attemptState.heldByAnotherAttempt) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : 'unknown error';
      try {
        if (this.deps.boundFinish !== undefined) {
          await this.deps.boundFinish(request, 'unresolved', reason, options.attempt);
        } else if (this.deps.atomicFinish !== undefined) {
          await this.deps.atomicFinish(request, 'unresolved', reason, options.attempt);
        } else {
          await this.deps.runs.finish(request.runId, 'unresolved', reason);
        }
      } catch {
        // The run record is the last resort; if even it cannot be written, there is nothing further to
        // do here and the original failure is the one worth surfacing.
      }
      throw error;
    } finally {
      // The root span is ended exactly once, on every path — success, a caught failure or a throw — so
      // a run never leaves an open span behind (R39/R40).
      runSpan.end();
    }
  }

  /** The run body, separated so the root span's `finally` can wrap every exit path. */
  private async executeRun(
    request: RunRequest,
    options: ExecuteOptions,
    trace: RunTrace,
    runSpan: Span,
    attemptState: { heldByAnotherAttempt: boolean; started: boolean },
  ): Promise<RunResult> {
    if (this.deps.boundStart !== undefined) {
      const outcome = await this.deps.boundStart(request, options.attempt);
      if (outcome === 'canceled') {
        // The configured boundary committed the cancellation and its event in the same transaction.
        return { runId: request.runId, status: 'canceled', stages: [], traceId: trace.traceId };
      }
      if (outcome !== 'started') {
        throw new Error('run delivery refused: durable intent unavailable or does not authorize this start');
      }
    } else {
      // Legacy path: cancellation is read before starting, without binding the queued request.
      if (await this.deps.runs.cancelRequested(request.runId)) {
        const reason =
          'cancellation was requested before this run started; no stage was attempted and no claim was taken';
        if (this.deps.atomicFinish !== undefined) {
          await this.deps.atomicFinish(request, 'canceled', reason, undefined, true);
        } else {
          await this.deps.runs.finish(request.runId, 'canceled', reason);
          await this.deps.eventLog.append({
            actor: request.actor,
            type: 'run.canceled',
            payload: { runId: request.runId, status: 'canceled', reason, stages: [] },
          });
        }
        return { runId: request.runId, status: 'canceled', stages: [], traceId: trace.traceId };
      }

      // A cancellation can commit after the first read but before start. The atomic pre-start
      // boundary accepts only a still-pending canceled row, so it is safe to try after refusal.
      try {
        await this.deps.runs.start(request.runId, options.attempt);
      } catch (startError) {
        if (this.deps.atomicFinish !== undefined) {
          const reason = 'cancellation was requested before this run started; no stage was attempted and no claim was taken';
          try {
            await this.deps.atomicFinish(request, 'canceled', reason, undefined, true);
            return { runId: request.runId, status: 'canceled', stages: [], traceId: trace.traceId };
          } catch {
            // Missing, running, terminal, uncanceled or unreachable: preserve the original error.
          }
        }
        throw startError;
      }
    }
    attemptState.started = true;

    await this.deps.eventLog.append({
      actor: request.actor,
      type: 'run.started',
      payload: {
        runId: request.runId,
        kind: request.kind,
        ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
      },
    });

    // Project identity is checked before any stage is authorized or claimed. A configured
    // `authorizeProject` is the authorization boundary (the worker refuses a product the operator does
    // not own, including an unscoped run); the durable-record comparison then catches a payload edited
    // in the queue that disagrees with the intent row. Without an authorizer the ids remain the
    // documented caller-supplied claim, not an authenticated one.
    const scopeRefusal = await this.checkRecordedScope(request);
    if (scopeRefusal !== undefined) {
      if (this.deps.boundFinish !== undefined) {
        await this.deps.boundFinish(request, 'failed', scopeRefusal.reason, options.attempt);
      } else if (this.deps.atomicFinish !== undefined) {
        await this.deps.atomicFinish(request, 'failed', scopeRefusal.reason, options.attempt);
      } else {
        await this.deps.runs.finish(request.runId, 'failed', scopeRefusal.reason);
      }
      await this.deps.eventLog.append({
        actor: request.actor,
        type: scopeRefusal.event,
        payload: { runId: request.runId, reason: scopeRefusal.reason },
      });
      await this.raiseAlerts(trace, request.runId);
      return { runId: request.runId, status: 'failed', stages: [], traceId: trace.traceId };
    }

    // Check project scope before retrieving knowledge or recording the retrieved item identifiers.
    // An orchestrator owns per-stage retrieval, so the executor does not retrieve in that mode.
    if (this.deps.memory !== undefined && this.deps.orchestrator === undefined) {
      await this.retrieveRunContext(request, runSpan);
    }

    const stages: StageResult[] = [];
    const replayedStageKeys: string[] = [];
    let ok = true;
    /** Why the run stopped for a cancellation, when it did; `null` means it was not canceled. */
    let canceled: string | null = null;

    for (const spec of request.stages) {
      // Between stages, and before this stage is authorized or claimed: if the operator asked to
      // cancel, nothing of this stage happens — no policy decision, no claim, no body. Reaching this
      // check means every earlier stage settled, so the stop is at a boundary the attempt can attest.
      if (await this.deps.runs.cancelRequested(request.runId)) {
        canceled = `cancellation was requested; no claim was taken for stage '${spec.key}' and no further stage was started`;
        break;
      }
      const stageSpan = runSpan.startChild(`stage:${spec.key}`, { action: spec.action });
      // The label is resolved here rather than copied from the request: a stage may claim trust, but
      // only a provenance this deployment recorded can substantiate the claim, so the claim cannot be
      // the grant (R18–R20). Every stage gets a label — including unlabelled ones — because an absent
      // label must never be the thing that lets a live-system action through.
      const trustLabel = await this.substantiateTrust(spec);
      // Provenance travels with the authorization request too, so the decision record keeps the
      // reference the refusal (or the grant) was argued from.
      const context: PolicyContext = {
        ...(request.productId === undefined ? {} : { productId: request.productId }),
        trustLabel,
        ...(spec.provenanceId === undefined ? {} : { provenanceId: spec.provenanceId }),
      };
      const authorizeRequest: AuthorizeRequest = {
        actor: request.actor,
        action: spec.action,
        resource: spec.resource,
        // `context` always carries the resolved trust label, so it is always present — the previous
        // `Object.keys(context).length === 0` guard was dead (the key set is never empty).
        context,
      };
      // A stage carrying a capability is dispatched through the mesh, so its authority comes from the
      // card the capability resolves to — read here, from the mesh, rather than from this request's
      // label. `requiredAuthorization` is optional on the port; a port without it cannot authorize a
      // mesh stage at all, and every mesh stage is denied below rather than dispatched on its label.
      const orchestratorPort = this.deps.orchestrator;
      const meshCapability = orchestratorPort === undefined ? undefined : spec.capability;
      const meshBinding =
        orchestratorPort === undefined || meshCapability === undefined
          ? undefined
          : orchestratorPort.requiredAuthorization?.(
              meshCapability,
              spec.skillId ?? meshCapability,
            );
      // The handler is chosen by key, while action/resource come from the request. Where a handler
      // declares its actual operation, fail closed on a mismatch before policy or approval can treat
      // a sensitive effect as a more permissive action. Mesh dispatch has its own declaration, read
      // from the card above and enforced below.
      const localHandler =
        meshCapability !== undefined
          ? undefined
          : Object.hasOwn(this.deps.handlers, spec.key)
            ? this.deps.handlers[spec.key]
            : undefined;
      // The context this attempt's handler will be given, built **before** policy, approval, the claim
      // and the body. A registration may declare its operation as a resolver over it, and the binding
      // has to be derived from the same params the body will act on — not from the label the request
      // carries. The attempt's abort signal is added when the body starts, because it does not exist
      // yet and a binding resolver has no use for it.
      const stageContext: StageContext = {
        runId: request.runId,
        stageKey: spec.key,
        ...(request.productId === undefined ? {} : { productId: request.productId }),
        replayedStageKeys: [...replayedStageKeys],
        completedStageKeys: stages.filter((stage) => stage.status === 'succeeded').map((stage) => stage.key),
        params: spec.params ?? {},
        span: stageSpan,
      };
      const required = localHandler?.requiredAuthorization;
      // Resolved once per attempt. A resolver that answers `undefined` has not established what this
      // stage would do, and a resolver that throws has not either: both are a refusal, never a pass.
      // Neither runs the body on the caller's label, and neither leaves a claim behind.
      let resolved: StageBinding | undefined;
      let unresolvedRefusal: string | undefined;
      if (typeof required === 'function') {
        try {
          resolved = required(stageContext);
        } catch (error) {
          unresolvedRefusal =
            `stage '${spec.key}' could not establish the operation its handler performs: ` +
            `${error instanceof Error ? error.message : 'unknown error'}`;
        }
      } else {
        resolved = required;
      }
      const bindingRefusal =
        required === undefined
          ? undefined
          : unresolvedRefusal !== undefined
            ? unresolvedRefusal
            : resolved === undefined
              ? `stage '${spec.key}' is handled by a registration whose binding no stage parameter establishes`
              : resolved.action !== spec.action || resolved.resource !== spec.resource
                ? `stage '${spec.key}' must request ${resolved.action} on ${resolved.resource}`
                : undefined;
      // The request can ask for retries, but only trusted handler registration can assert safety.
      // An unannotated handler or mesh dispatch keeps its claim if the body outcome is uncertain.
      const retrySafe = spec.retrySafe === true && localHandler?.retrySafe === true;
      // What the handler declares it does inside the stage. Only trusted registration can declare it, so
      // the one approval the stage raises below can say what it covers — and nothing else is covered by
      // it. A handler that declares nothing keeps the previous behaviour: its internal approvals are its
      // own problem and fail the stage.
      const internalActions = declaredInternalActions(localHandler);
      const requiredProject = localHandler?.requiredProjectParam;
      const suppliedProject =
        requiredProject === undefined ? undefined : readParam(spec.params, requiredProject);
      // A handler that consumes the run's project declares the param it reads it from. A stage that
      // supplies a different one is refused here — before policy, approval, the claim and the body — so
      // a stage cannot be pointed at another project's effects while its key still names the handler.
      const projectRefusal =
        requiredProject === undefined ||
        suppliedProject === undefined ||
        request.productId === undefined ||
        suppliedProject === request.productId
          ? undefined
          : `stage '${spec.key}' supplies ${requiredProject} '${suppliedProject}' but the run's product is '${request.productId}'`;
      let refusal: string | undefined;
      if (meshCapability !== undefined) {
        const meshSkill = spec.skillId ?? meshCapability;
        // The declaration is the card's, so the request must name exactly it. Both arms refuse here —
        // before policy, approval, the effect claim and the dispatch — which is why a refused mesh
        // stage leaves no stalled claim behind for an operator to resolve.
        refusal =
          meshBinding === undefined
            ? `stage '${spec.key}' is mesh-dispatched through capability '${meshCapability}', whose card declares no policy binding for skill '${meshSkill}'`
            : meshBinding.action !== spec.action || meshBinding.resource !== spec.resource
              ? `stage '${spec.key}' must request ${meshBinding.action} on ${meshBinding.resource} for capability '${meshCapability}'`
              : undefined;
      } else if (bindingRefusal !== undefined) {
        refusal = bindingRefusal;
      } else {
        refusal = projectRefusal;
      }
      let decision =
        refusal === undefined
          ? this.deps.policy.authorize(authorizeRequest)
          : {
              result: 'deny' as const,
              reason: refusal,
              at: new Date().toISOString(),
            };
      // A stage the policy **allows** is not yet a decision about the effects its body performs: under
      // `POLICY_APPROVAL_THRESHOLD=write` a `read` stage (`plan`, `review`, research `normalize`) is
      // allowed outright while the `model_call` that handler declares is a write-class action the same
      // policy holds for a human. So the boundary asks about each declared action once, with this
      // stage's actor and context and this stage's resource, and the one question the stage raises
      // below is then about everything the stage will do.
      //
      // Nothing else happens here: the probe claims no effect, runs no handler and sets no
      // `approvedActions`, and its only trace is the policy decision it records — the same record the
      // stage's own decision leaves. A `deny` decides the stage before the claim and the body; a hold
      // becomes the stage's hold, answered once; `allow` changes nothing. When the stage is already
      // held or denied, nothing is probed: one approval already covers the declaration.
      //
      // The bound this cannot cross: the probe asks about an **action** on the stage's resource, so a
      // custom policy that gates by the resource of the individual call (a host, a workspace path) is
      // outside it. Such a policy can still hold a call inside the body, where the real resource is
      // checked and the stage fails — this covers the action, not every resource it may touch.
      if (decision.result === 'allow' && internalActions.length > 0) {
        for (const action of internalActions) {
          const probe = this.deps.policy.authorize({
            actor: request.actor,
            action,
            resource: spec.resource,
            context,
          });
          if (probe.result === 'deny') {
            decision = {
              ...probe,
              reason:
                `stage '${spec.key}' is denied before its body ran: the internal action it declared, ` +
                `'${action}', is denied — ${probe.reason}`,
            };
            break;
          }
          if (probe.result === 'require_approval') {
            decision = {
              ...probe,
              reason:
                `stage '${spec.key}' declares the internal action '${action}', which requires ` +
                `approval: ${probe.reason}`,
            };
            break;
          }
        }
      }
      let deniedBy: string | null = null;
      if (decision.result === 'require_approval' && this.deps.approvals !== undefined) {
        // The operation names exactly what approving does, so the inbox never asks a vaguer question
        // than the one it answers; the same wording on a redelivery resumes the same pending row. The
        // run is the approval's own field, so it is not repeated here. The internal actions the handler
        // declares are named in the same question — one decision for the stage and the effects it
        // performs — and in a fixed order, so a redelivery asks the identical question.
        const raised = await this.deps.approvals.raise({
          runId: request.runId,
          stageId: spec.key,
          gateKey: 'policy',
          operations: [
            `${spec.action} on ${spec.resource} (stage ${spec.key}; request ${stageRequestFingerprint(spec)})`,
            ...internalActionOperations(spec.key, internalActions),
          ],
          evidence: [decision.reason],
        });
        if (raised.record.outcome === 'approved') {
          // Authorized again, not waved through: the approval answers a gate that asks for a human and
          // nothing else, so a switch engaged while it waited still refuses the stage.
          decision = this.deps.policy.authorize({
            ...authorizeRequest,
            context: { ...context, approved: true },
          });
          // The approval covers the declared internal actions of **this** attempt, and only once the
          // stage was re-authorized: a switch engaged while it waited leaves the stage denied and the
          // set unset. The body reads it from this context alone, so it cannot outlive the stage.
          if (decision.result === 'allow' && internalActions.length > 0) {
            stageContext.approvedActions = new Set(internalActions);
          }
        } else if (raised.record.outcome === 'denied') {
          deniedBy = raised.record.actor ?? 'an operator';
        }
      }

      if (decision.result !== 'allow') {
        const status = decision.result === 'require_approval' && deniedBy === null ? 'blocked' : 'denied';
        if (deniedBy !== null) {
          decision = {
            ...decision,
            result: 'deny',
            reason: `${deniedBy} denied the approval this stage needed: ${decision.reason}`,
          };
        }
        stageSpan.setError(decision.reason);
        stageSpan.end();
        await this.deps.eventLog.append({
          actor: request.actor,
          type: `stage.${status}`,
          payload: { runId: request.runId, key: spec.key, reason: decision.reason },
        });
        stages.push({
          key: spec.key,
          action: spec.action,
          status,
          decision,
          detail: decision.reason,
        });
        ok = false;
        break;
      }

      const key: EffectKey = { runId: request.runId, stageKey: spec.key, effectKey: spec.key };
      const ledger = this.deps.effects;
      const owner = randomUUID();

      const claim = await ledger.claim(key, spec.action, owner);
      if (claim !== 'claimed') {
        // A redelivery of work already done. Not running the body is the entire point (R6/R7).
        const replayed = claim === 'already-applied';
        if (!replayed) attemptState.heldByAnotherAttempt = true;
        const detail = replayed
          ? 'effect already applied; redelivery skipped'
          : 'another attempt holds this effect and has not completed it; whether it was applied is unknown';
        if (!replayed) {
          stageSpan.setError(detail);
        }
        stageSpan.setAttribute('effect.claim', claim);
        stageSpan.end();
        await this.deps.eventLog.append({
          actor: request.actor,
          type: replayed ? 'stage.idempotent_replay' : 'stage.effect_stalled',
          payload: { runId: request.runId, key: spec.key, detail },
        });
        stages.push({
          key: spec.key,
          action: spec.action,
          // Not `failed`: another attempt may have applied the effect and lost only the record of it.
          // Reporting a failure here asserts something the ledger cannot tell us (audit F5).
          status: replayed ? 'succeeded' : 'unresolved',
          decision,
          detail,
        });
        if (!replayed) {
          ok = false;
          break;
        }
        replayedStageKeys.push(spec.key);
        continue;
      }
      // The successful claim's owner is this attempt's fence token. Built-in handlers derive provider
      // idempotency keys from it; a new attempt gets a new owner and therefore a new key.
      stageContext.fenceToken = owner;

      // The body and the completion are separated deliberately. A failure *after* the body returned is
      // not a failure of the effect: the effect happened, and the only thing that can be lost is the
      // record of it. Releasing the claim there deleted the proof an applied effect requires and let
      // the next delivery apply it again (audit F1), so the completion has its own failure path that
      // never releases.
      let detail: string;
      // The run's cancellation source for this body. It is created per stage, started immediately before
      // the body and stopped the moment the body settles, so the poll exists only while there is
      // something in flight to stop. Its signal is what reaches the model and sandbox calls.
      const cancellation = new RunCancellationSource(this.deps.runs, request.runId);
      try {
        cancellation.start();
        detail = await awaitBodyWithAbortGrace(
          this.runStageBody(spec, stageContext, cancellation.signal), cancellation.signal,
        );
        // A handler may ignore abort and resolve anyway. Once interrupted, its outcome is unknown;
        // do not complete the claim or record a successful stage from that late result.
        if (cancellation.signal.aborted) {
          throw cancellation.signal.reason instanceof Error
            ? cancellation.signal.reason
            : new CancellationRequestedError(request.runId);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        // An abort of this attempt's own source is not evidence about the effect: the call was
        // interrupted, so whatever the body declared, the stage is `unresolved` and its claim stays. A
        // `canceled` verdict is still only written where the attempt can attest it stopped (the boundary
        // rules below), never because a call was cut short.
        const aborted = cancellation.signal.aborted;
        const monitoringFailed = cancellation.signal.reason instanceof CancellationMonitoringError;
        // A body may declare its outcome (`StageOutcome`) rather than let `retrySafe` infer it: a
        // confirmed failure and an unknown outcome are different facts, and a provider that answered
        // "no" is not the same as one that never answered. Without a declaration the previous rule
        // applies unchanged, so every existing stage behaves exactly as before.
        const declared = error instanceof StageOutcome ? error.outcome : undefined;
        const outcome: 'failed' | 'unresolved' = aborted
          ? 'unresolved'
          : (declared ?? (retrySafe ? 'failed' : 'unresolved'));
        stageSpan.setError(reason);
        if (aborted) {
          stageSpan.setAttribute('stage.aborted', true);
        }
        stageSpan.end();
        if (outcome === 'failed') {
          // Re-running a body that cannot duplicate an effect is safe, so the claim is released and a
          // retry may re-attempt it. The ledger refuses to release an applied claim, so this cannot
          // delete a completed effect. A *declared* `failed` on a stage that is not `retrySafe` is not
          // released: the run verdict is `failed`, but the claim stays — so a redelivery of that stage
          // reports `effect_stalled` and the run reads `unresolved` instead. That flip is deliberate:
          // releasing a claim the stage never declared safe to repeat is the one thing that could
          // apply the effect twice, and the ledger cannot tell a body that failed cleanly from one that
          // failed after applying (audit F5).
          if (retrySafe) {
            await ledger.release(key, owner);
          }
          await this.deps.eventLog.append({
            actor: request.actor,
            type: 'stage.failed',
            payload: { runId: request.runId, key: spec.key, detail: reason },
          });
          stages.push({
            key: spec.key,
            action: spec.action,
            status: 'failed',
            decision,
            detail: reason,
          });
        } else {
          // The body may have applied an effect before throwing, so the claim stays and nothing retries
          // it blindly. Calling this `failed` would assert that no effect was applied, which the
          // executor cannot know (M39). The `retrySafe` arm is unreachable here (a retry-safe stage
          // without a declaration takes the `failed` branch above), so only a declaration of
          // `unresolved` reads the reason bare.
          const detail = aborted
            ? monitoringFailed
              ? `cancellation monitoring became unavailable while stage '${spec.key}' ran; an abort signal was issued, ` +
                `the handler may still be running, and its effects are unknown: ${reason}`
              : `cancellation was requested while stage '${spec.key}' ran; the signal was aborted, ` +
                `the handler may still be running, and its effects are unknown: ${reason}`
            : declared !== undefined
              ? reason
              : `body failed and retry safety was not established: ${reason}`;
          await this.deps.eventLog.append({
            actor: request.actor,
            type: 'stage.unresolved',
            payload: {
              runId: request.runId,
              key: spec.key,
              reason,
              note: aborted
                ? monitoringFailed
                  ? 'cancellation monitoring was unavailable; the body may still be running and its effects are unknown, so no retry is attempted'
                  : 'the abort signal was issued; the body may still be running and its effects are unknown, so no retry is attempted'
                : 'the body failed; whether it applied an effect is unknown, so no retry is attempted',
            },
          });
          stages.push({
            key: spec.key,
            action: spec.action,
            status: 'unresolved',
            decision,
            detail,
          });
        }
        // A stage that settled as failed has stopped, so an intent recorded while it ran is honoured and
        // no further stage is started. Nothing is released because of the cancellation: `ledger.release`
        // above happened only on the stage's own `retrySafe` terms, exactly as it does without a cancel.
        // An aborted stage reads `unresolved` above, so it never reaches this rule: an unknown effect, by
        // the plan's own rule, keeps the run unresolved and leaves the human to close it.
        if (outcome === 'failed' && (await this.deps.runs.cancelRequested(request.runId))) {
          canceled =
            `cancellation was requested while stage '${spec.key}' ran; the stage settled as failed ` +
            `(${reason}) and no further stage was started`;
        }
        ok = false;
        break;
      } finally {
        // The body has settled, one way or another: nothing is in flight to stop, so nothing polls.
        cancellation.stop();
      }

      let completed = false;
      try {
        await ledger.complete(key, detail, owner);
        await this.deps.eventLog.append({
          actor: request.actor,
          type: 'stage.succeeded',
          payload: { runId: request.runId, key: spec.key, detail },
        });
        stageSpan.end();
        stages.push({ key: spec.key, action: spec.action, status: 'succeeded', decision, detail });
        completed = true;
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        // The effect was applied; only its record failed. Do not release, and do not call it a
        // failure: an unresolved effect is reported as such so nothing retries it blindly (M39).
        stageSpan.setError(`effect applied but not recorded: ${reason}`);
        stageSpan.end();
        await this.deps.eventLog.append({
          actor: request.actor,
          type: 'stage.unresolved',
          payload: {
            runId: request.runId,
            key: spec.key,
            detail,
            reason,
            note: 'the effect was applied but its completion was not recorded',
          },
        });
        stages.push({
          key: spec.key,
          action: spec.action,
          status: 'unresolved',
          decision,
          detail: `applied but not recorded: ${reason}`,
        });
        ok = false;
        break;
      }
      // The stage settled and its attempt has stopped, so an intent recorded while it ran can be
      // honoured after the fact: the next stage is not started. The stage's own success is already
      // recorded above and nothing about its claim changes.
      if (completed && (await this.deps.runs.cancelRequested(request.runId))) {
        canceled =
          `cancellation was requested while stage '${spec.key}' ran; it settled and no further stage was started`;
        break;
      }
    }

    // An `unresolved` stage makes the run unresolved, not failed: a failure is a claim about the
    // world, and an effect that may or may not have been applied is not evidence for one (F2). A
    // `blocked` stage is the same kind of non-verdict — it needs a human, which is not a failure — so
    // it too reads `unresolved` and is never conflated with `failed`. A cancellation that reached a
    // stage boundary — or was asked for while a stage ran and that stage settled — reads `canceled`,
    // which is a verdict about intent and never a claim that an effect was rolled back.
    const status: RunResult['status'] =
      canceled !== null
        ? 'canceled'
        : ok
          ? 'succeeded'
          : stages.some((stage) => stage.status === 'unresolved' || stage.status === 'blocked')
            ? 'unresolved'
            : 'failed';
    const reason =
      canceled ?? (ok ? undefined : stages.find((stage) => stage.status !== 'succeeded')?.detail);
    if (attemptState.heldByAnotherAttempt) {
      // A claimed effect can belong to a still-live attempt. Do not let this observer win the
      // terminal-state race; reconciliation must handle the genuinely abandoned case.
      await this.deps.eventLog.append({
        actor: request.actor,
        type: 'run.deferred',
        payload: { runId: request.runId, reason, ...(options.attempt === undefined ? {} : { attempt: options.attempt }) },
      });
      await this.raiseAlerts(trace, request.runId);
      return { runId: request.runId, status, stages, traceId: trace.traceId };
    }
    if (this.deps.boundFinish !== undefined) {
      await this.deps.boundFinish(request, status, reason, options.attempt);
    } else if (this.deps.atomicFinish !== undefined) {
      await this.deps.atomicFinish(request, status, reason, options.attempt);
    } else {
      await this.deps.runs.finish(request.runId, status, reason);
      await this.deps.eventLog.append({
        actor: request.actor,
        // A canceled verdict has its own type for consumers filtering completed work.
        type: status === 'canceled' ? 'run.canceled' : 'run.finished',
        payload: {
          runId: request.runId,
          status,
          ...(reason === undefined ? {} : { reason }),
          ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
        },
      });
    }

    // Evaluated before the root span ends (the `finally` in `execute` ends it), so the alert rules see
    // the run's spans as they are closed by the loop rather than after the trace is sealed.
    await this.raiseAlerts(trace, request.runId);

    return { runId: request.runId, status, stages, traceId: trace.traceId };
  }

  /**
   * Gives the alert rules their first reader (R39/R40). Advisory: a failing sink never fails the run,
   * and a failure to raise is recorded rather than swallowed.
   */
  private async raiseAlerts(trace: RunTrace, runId: string): Promise<void> {
    const sink = this.deps.alerts;
    if (sink === undefined) {
      return;
    }
    for (const alert of checkAlerts(trace, this.deps.alertRules ?? [errorSpanRule])) {
      try {
        await sink.raise({ ...alert, runId: alert.runId ?? runId });
      } catch (error) {
        await this.deps.eventLog.append({
          actor: 'system',
          type: 'alert.raise_failed',
          payload: { alert, reason: error instanceof Error ? error.message : 'unknown error' },
        });
      }
    }
  }

  /**
   * Retrieves the run's knowledge context once, before any stage. Advisory: a retrieval failure is
   * recorded to the event log and the run continues unchanged.
   */
  private async retrieveRunContext(request: RunRequest, span: Span): Promise<void> {
    const memory = this.deps.memory;
    if (memory === undefined) {
      return;
    }
    try {
      // R62 — a run's context is scoped to its product. A run with no product id reads the shared
      // layers only, which is the fail-closed outcome rather than a corpus-wide leak.
      const context = await memory.retrieve({
        task: `${request.kind}:${request.runId}`,
        ...(request.productId === undefined ? {} : { projectId: request.productId }),
      });
      span.setAttribute('memory.items', context.items.length);
      span.setAttribute('memory.negative', context.negativeKnowledge.length);
      await this.deps.eventLog.append({
        actor: request.actor,
        type: 'memory.retrieved',
        payload: {
          runId: request.runId,
          items: context.items.map((entry) => entry.item.id),
          omitted: context.omitted,
        },
      });
    } catch (error) {
      await this.deps.eventLog.append({
        actor: request.actor,
        type: 'memory.retrieval_failed',
        payload: {
          runId: request.runId,
          reason: error instanceof Error ? error.message : 'unknown error',
        },
      });
    }
  }

  /**
   * Whether the actor may use the requested product, and whether the request agrees with the product the
   * durable record holds. `undefined` when both checks pass — or when neither check is wired in, which
   * is the documented weaker case rather than a pass claim.
   *
   * The authorization check runs first: a configured `authorizeProject` is a real boundary, and a
   * refusal there is `run.scope_forbidden`, distinct from a payload that disagrees with its intent row
   * (`run.scope_mismatch`). An authorizer that throws is a refusal, never a pass. An absent product on
   * either side of the record comparison is a disagreement when the other side has one: a record written
   * for no product cannot be re-scoped by a payload, and a record written for a product cannot be
   * quietly unscoped.
   */
  private async checkRecordedScope(
    request: RunRequest,
  ): Promise<{ event: 'run.scope_forbidden' | 'run.scope_mismatch'; reason: string } | undefined> {
    const authorize = this.deps.authorizeProject;
    if (authorize !== undefined) {
      let allowed = false;
      try {
        allowed = await authorize({ actor: request.actor, productId: request.productId });
      } catch {
        allowed = false;
      }
      if (!allowed) {
        return {
          event: 'run.scope_forbidden',
          reason:
            `run '${request.runId}' product '${request.productId ?? 'none'}' is not owned by ` +
            `actor '${request.actor}'; refusing to run the stages`,
        };
      }
    }
    const read = this.deps.runProductOf;
    if (read === undefined) {
      return undefined;
    }
    const recorded = await read(request.runId);
    if (recorded === null && request.productId === undefined) {
      return undefined;
    }
    if (recorded !== null && recorded === request.productId) {
      return undefined;
    }
    return {
      event: 'run.scope_mismatch',
      reason:
        `run '${request.runId}' requests product '${request.productId ?? 'none'}' but its record holds ` +
        `'${recorded ?? 'none'}'; refusing to run the stages`,
    };
  }

  /**
   * The trust a stage's authorization decision is argued from. A `trusted` claim is honoured only
   * against a provenance this deployment recorded; every other case — no claim, no provenance, a
   * provenance recorded untrusted, or one the resolver has never seen — is untrusted, so silence is
   * never a grant (R18–R20). The resolver itself is a required dependency, so there is no
   * configuration in which the claim goes unexamined.
   *
   * Unlike the mesh, an unsubstantiable claim is *downgraded* here rather than refused outright: this
   * layer has an audited channel for the consequence — the policy denies the live-system action and
   * records why — so refusing loudly would only discard the audit record.
   */
  private async substantiateTrust(spec: StageSpec): Promise<TrustLabel> {
    if (spec.trustLabel !== 'trusted') {
      return 'untrusted';
    }
    if (spec.provenanceId === undefined) {
      return 'untrusted';
    }
    return (await this.deps.resolveProvenance(spec.provenanceId)) === 'trusted'
      ? 'trusted'
      : 'untrusted';
  }

  private async runStageBody(
    spec: StageSpec,
    stageContext: StageContext,
    signal: AbortSignal,
  ): Promise<string> {
    const orchestrator = this.deps.orchestrator;
    if (orchestrator !== undefined && spec.capability !== undefined) {
      // The mesh dispatch is given the attempt's signal, so a cancellation reaches the agent call the
      // way it reaches a local handler's model or sandbox call. The mesh settles the dispatch on the
      // abort itself rather than waiting for the agent to notice, so the stage ends here — `unresolved`
      // on the abort path above, with its claim untouched — instead of at the end of a call nobody can
      // stop. The stage's action/resource travel with it as a *claim*: the mesh refuses a claim that
      // disagrees with what the resolved card declares.
      const outcome = await orchestrator.runStage({
        id: spec.key,
        capability: spec.capability,
        skillId: spec.skillId ?? spec.capability,
        payload: spec.params ?? {},
        authorization: { action: spec.action, resource: spec.resource },
        ...(spec.trustLabel === undefined ? {} : { trustLabel: spec.trustLabel }),
        ...(spec.provenanceId === undefined ? {} : { provenanceId: spec.provenanceId }),
        signal,
      });
      stageContext.span.setAttribute('mesh.producer', outcome.producerId);
      stageContext.span.setAttribute('mesh.reviewer', outcome.reviewerId);
      stageContext.span.setAttribute('mesh.review.score', outcome.score);
      if (!outcome.accepted) {
        throw new Error(
          `adversarial review rejected '${spec.key}' (score ${outcome.score.toFixed(3)})`,
        );
      }
      return `${outcome.producerId} -> ${outcome.reviewerId} (score ${outcome.score.toFixed(3)})`;
    }

    // Own-property lookup only: a stage keyed 'constructor' or 'toString' would otherwise resolve
    // through the prototype chain to a truthy non-handler and run it as if it were wired.
    const handler = Object.hasOwn(this.deps.handlers, spec.key)
      ? this.deps.handlers[spec.key]
      : undefined;
    if (handler === undefined) {
      throw new Error(`no handler for stage '${spec.key}'`);
    }
    // The same context the registration's binding was resolved from, plus the attempt's abort: a
    // resolver saw exactly the params this body acts on, and the signal exists from here on.
    const outcome = await handler.run({ ...stageContext, signal });
    return outcome.detail;
  }
}
