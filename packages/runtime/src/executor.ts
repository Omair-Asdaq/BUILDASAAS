import { checkAlerts, errorSpanRule } from '@buildasaas/observability';
import type { Span, Tracer } from '@buildasaas/observability';
import type { AuthorizeRequest, PolicyContext } from '@buildasaas/policy';
import type { TrustLabel } from '@buildasaas/shared-types';

import type { EffectKey } from './effects.js';
import { StageOutcome } from './stage-outcome.js';
import type {
  EventSink,
  ExecuteOptions,
  RunExecutorDeps,
  RunRequest,
  RunResult,
  StageApprovalHandoff,
  StageResult,
  StageSpec,
} from './types.js';

/** The trace type `Tracer.startTrace` hands back, without widening it to `unknown`. */
type RunTrace = ReturnType<Tracer['startTrace']>;

/** What raising an approval returns, structurally. */
type RaisedStageApproval = Awaited<ReturnType<StageApprovalHandoff['raise']>>;

/**
 * The exact operation a stage's approval must name. One definition, so the string a person approves
 * and the string recorded on the grant cannot drift apart.
 */
export function stageApprovalOperation(spec: Pick<StageSpec, 'action' | 'resource'>): string {
  return `${spec.action} on ${spec.resource}`;
}

function stageApprovalDetail(
  reason: string,
  approval: RaisedStageApproval | undefined,
): string {
  if (approval === undefined) {
    return reason;
  }
  const by = approval.record.actor ?? 'unknown';
  const rationale = approval.record.rationale;
  switch (approval.record.outcome) {
    case 'denied':
      return `approval denied by ${by}${rationale == null ? '' : `: ${rationale}`} (${reason})`;
    case 'edited':
      return `approval edited by ${by}: the executor cannot apply an edited operation, so the stage was not run (${reason})`;
    case 'escalated':
      return `approval escalated without a decision; the stage was not run (${reason})`;
    // The two plan-changing outcomes are decisions a human made at the *plan* gate. This gate is a
    // stage's own operation, which has no plan to revise or edit — so the stage is not run, and the
    // detail says which decision stopped it rather than calling both a denial.
    case 'revise':
      return `approval asked for a revised plan by ${by}: this gate authorises an operation, not a plan, so there is nothing to re-plan and the stage was not run (${reason})`;
    case 'edit-plan':
      return `approval asked to edit the plan by ${by}: this gate authorises an operation, not a plan, so the stage was not run (${reason})`;
    case 'approved':
      return reason;
  }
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
  constructor(private readonly deps: RunExecutorDeps) {}

  async execute(request: RunRequest, options: ExecuteOptions = {}): Promise<RunResult> {
    const trace = this.deps.tracer.startTrace(request.runId);
    const runSpan = trace.root('workflow', { kind: request.kind, actor: request.actor });

    try {
      return await this.executeRun(request, options, trace, runSpan);
    } catch (error) {
      // A rejection from `runs.start`, `policy.authorize`, `effects.claim` or a pre-termination
      // `eventLog.append` would otherwise escape with the run left `running` forever and the root span
      // open. Fail closed: record an `unresolved` verdict before rethrowing, so a run cannot be
      // stranded. The store's guarded `finish` means a verdict already recorded on the happy path wins.
      // Only on the final delivery: when a retry is coming, it records the verdict, and a terminal
      // `unresolved` written now would be the first verdict and win over the retry's real one.
      if (options.finalAttempt === false) {
        throw error;
      }
      const reason = error instanceof Error ? error.message : 'unknown error';
      try {
        await this.deps.runs.finish(request.runId, 'unresolved', reason);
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
  ): Promise<RunResult> {
    // The record comes before the announcement, so a run that is visible in the log is also visible in
    // the run table — which is what makes a run that vanished detectable (R55, R56).
    await this.deps.runs.start(request.runId, options.attempt);

    await this.deps.eventLog.append({
      actor: request.actor,
      type: 'run.started',
      payload: {
        runId: request.runId,
        kind: request.kind,
        ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
      },
    });

    // One retrieval owner per run: when an orchestrator is wired it retrieves per stage (with the
    // right role profile), so the executor does not retrieve as well.
    if (this.deps.memory !== undefined && this.deps.orchestrator === undefined) {
      await this.retrieveRunContext(request, runSpan);
    }

    const stages: StageResult[] = [];
    let ok = true;

    for (const spec of request.stages) {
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
      const decision = this.deps.policy.authorize(authorizeRequest);

      if (decision.result !== 'allow') {
        // `require_approval` is the policy's "ask a human" verdict. With a handoff it raises the exact
        // operation, waits for the decision and — only on `approved` — runs the stage. Without one it
        // stays `blocked`, at the cost of an `unresolved` run nobody can resume; a dead end is honest,
        // but a durable approval is what makes the verdict actionable.
        const approval =
          decision.result === 'require_approval'
            ? await this.requestStageApproval(request, spec, decision.reason)
            : undefined;
        if (approval?.record.outcome !== 'approved') {
          const status: 'denied' | 'blocked' =
            decision.result === 'deny' || approval?.record.outcome === 'denied' ? 'denied' : 'blocked';
          const detail = stageApprovalDetail(decision.reason, approval);
          stageSpan.setError(detail);
          stageSpan.end();
          await this.deps.eventLog.append({
            actor: request.actor,
            type: `stage.${status}`,
            payload: {
              runId: request.runId,
              key: spec.key,
              reason: detail,
              ...(approval === undefined
                ? {}
                : {
                    approvalId: approval.record.id,
                    approvalOutcome: approval.record.outcome,
                  }),
            },
          });
          stages.push({
            key: spec.key,
            action: spec.action,
            status,
            decision,
            detail,
          });
          ok = false;
          break;
        }
        // The human confirmed the operation; the original policy verdict stays on the record and the
        // grant is the approval, exactly as `DeploymentService` treats a confirmed deployment.
        stageSpan.setAttribute('stage.approval', 'granted');
        await this.deps.eventLog.append({
          actor: request.actor,
          type: 'stage.approval_granted',
          payload: {
            runId: request.runId,
            key: spec.key,
            operation: stageApprovalOperation(spec),
            approvalId: approval.record.id,
            ...(approval.record.actor == null ? {} : { by: approval.record.actor }),
          },
        });
      }

      const key: EffectKey = { runId: request.runId, stageKey: spec.key, effectKey: spec.key };
      const ledger = this.deps.effects;

      const claim = await ledger.claim(key, spec.action);
      if (claim !== 'claimed') {
        // A redelivery of work already done. Not running the body is the entire point (R6/R7).
        const replayed = claim === 'already-applied';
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
        continue;
      }

      // The body and the completion are separated deliberately. A failure *after* the body returned is
      // not a failure of the effect: the effect happened, and the only thing that can be lost is the
      // record of it. Releasing the claim there deleted the proof an applied effect requires and let
      // the next delivery apply it again (audit F1), so the completion has its own failure path that
      // never releases.
      let detail: string;
      try {
        detail = await this.runStageBody(request, spec, stageSpan);
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        // A body may declare its outcome (`StageOutcome`) rather than let `retrySafe` infer it: a
        // confirmed failure and an unknown outcome are different facts, and a provider that answered
        // "no" is not the same as one that never answered. Without a declaration the previous rule
        // applies unchanged, so every existing stage behaves exactly as before.
        const declared = error instanceof StageOutcome ? error.outcome : undefined;
        const outcome: 'failed' | 'unresolved' =
          declared ?? (spec.retrySafe === true ? 'failed' : 'unresolved');
        stageSpan.setError(reason);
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
          if (spec.retrySafe === true) {
            await ledger.release(key);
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
          const detail =
            declared !== undefined
              ? reason
              : `body failed and the stage is not declared retrySafe: ${reason}`;
          await this.deps.eventLog.append({
            actor: request.actor,
            type: 'stage.unresolved',
            payload: {
              runId: request.runId,
              key: spec.key,
              reason,
              note: 'the body failed; whether it applied an effect is unknown, so no retry is attempted',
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
        ok = false;
        break;
      }

      try {
        await ledger.complete(key, detail);
        await this.deps.eventLog.append({
          actor: request.actor,
          type: 'stage.succeeded',
          payload: { runId: request.runId, key: spec.key, detail },
        });
        stageSpan.end();
        stages.push({ key: spec.key, action: spec.action, status: 'succeeded', decision, detail });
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
    }

    // An `unresolved` stage makes the run unresolved, not failed: a failure is a claim about the
    // world, and an effect that may or may not have been applied is not evidence for one (F2). A
    // `blocked` stage is the same kind of non-verdict — it needs a human, which is not a failure — so
    // it too reads `unresolved` and is never conflated with `failed`.
    const status: RunResult['status'] = ok
      ? 'succeeded'
      : stages.some((stage) => stage.status === 'unresolved' || stage.status === 'blocked')
        ? 'unresolved'
        : 'failed';
    const reason = ok ? undefined : stages.find((stage) => stage.status !== 'succeeded')?.detail;
    await this.deps.runs.finish(request.runId, status, reason);
    await this.deps.eventLog.append({
      actor: request.actor,
      type: 'run.finished',
      payload: {
        runId: request.runId,
        status,
        ...(reason === undefined ? {} : { reason }),
        ...(options.attempt === undefined ? {} : { attempt: options.attempt }),
      },
    });

    // Evaluated before the root span ends (the `finally` in `execute` ends it), so the alert rules see
    // the run's spans as they are closed by the loop rather than after the trace is sealed.
    await this.raiseAlerts(trace, request.runId);

    return { runId: request.runId, status, stages, traceId: trace.traceId };
  }

  /**
   * Raises the durable approval a `require_approval` verdict calls for. Absent a handoff there is no
   * human path, so the caller records `blocked` and the run ends `unresolved` rather than pretending
   * the action was refused.
   */
  private requestStageApproval(
    request: RunRequest,
    spec: StageSpec,
    reason: string,
  ): Promise<RaisedStageApproval> | undefined {
    const handoff = this.deps.approvals;
    if (handoff === undefined) {
      return undefined;
    }
    return handoff.raise({
      runId: request.runId,
      stageId: spec.key,
      gateKey: 'stage',
      operations: [stageApprovalOperation(spec)],
      evidence: [reason],
    });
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

  private async runStageBody(request: RunRequest, spec: StageSpec, span: Span): Promise<string> {
    const orchestrator = this.deps.orchestrator;
    if (orchestrator !== undefined && spec.capability !== undefined) {
      const outcome = await orchestrator.runStage({
        id: spec.key,
        capability: spec.capability,
        skillId: spec.skillId ?? spec.capability,
        payload: spec.params ?? {},
        ...(spec.trustLabel === undefined ? {} : { trustLabel: spec.trustLabel }),
        ...(spec.provenanceId === undefined ? {} : { provenanceId: spec.provenanceId }),
      });
      span.setAttribute('mesh.producer', outcome.producerId);
      span.setAttribute('mesh.reviewer', outcome.reviewerId);
      span.setAttribute('mesh.review.score', outcome.score);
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
    const outcome = await handler.run({
      runId: request.runId,
      ...(request.productId === undefined ? {} : { productId: request.productId }),
      stageKey: spec.key,
      params: spec.params ?? {},
      span,
    });
    return outcome.detail;
  }
}
