import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { SCOPE_ADOPTED_EVENT, adoptedScopeStages } from '@buildasaas/contracts';
import type { Deployment, Event, RunStatus } from '@buildasaas/contracts';

import { ApiError } from '../api/client';
import { useClient } from '../api/context';
import {
  ApprovalCard,
  CLARIFICATION_GATE,
  ErrorNote,
  Pill,
  Progress,
  StatusChip,
  Stepper,
  Time,
  elapsed,
} from '../components';
import { summarizeOrchestration } from '../orchestration';
import type { RunOrchestration } from '../orchestration';
import { describeEvent, phaseFraction, phaseProgress } from '../pipeline';
import { formatUsd, summarizeUsage } from '../usage';
import type { RunUsage } from '../usage';

type Tab = 'timeline' | 'approvals' | 'plan';

/** The events the plan stage appends when a human changes the plan. */
const PLAN_EDITED_EVENT = 'agent_path.plan-edited';
const PLAN_PROPOSED_EVENT = 'agent_path.plan-proposed';
const REVISED_EVENT = 'agent_path.revised';
const REPLANNED_EVENT = 'agent_path.replanned';

/**
 * The plan this run recorded, read from its own events.
 *
 * Two sources, newest first: the `detail` of the newest `stage.succeeded` whose key is `plan` (what
 * `agent-path.ts` returns, and the only place the plan lands once the stage closes), and an
 * `agent_path.plan-proposed` event, which the planner appends **before** a clarification gate waits — so
 * the tab can show the plan an operator is being asked about while they can still change it.
 * `GET /api/runs/:id/events` returns both; nothing here is invented and no route is added.
 */
export function recordedPlan(events: readonly Event[]): string | null {
  for (const event of [...events].reverse()) {
    const payload = event.payload as
      | { key?: unknown; detail?: unknown; plan?: unknown; authoredBy?: unknown }
      | null;
    if (
      event.type === 'stage.succeeded' &&
      payload?.key === 'plan' &&
      typeof payload.detail === 'string' &&
      payload.detail.trim() !== ''
    ) {
      return payload.detail;
    }
    if (
      event.type === PLAN_PROPOSED_EVENT &&
      typeof payload?.plan === 'string' &&
      payload.plan.trim() !== ''
    ) {
      return payload.plan;
    }
  }
  return null;
}

/** Who wrote the newest plan the run recorded: an `edit-plan` decision, or the planner. */
export function newestPlanAuthor(events: readonly Event[]): 'model' | 'human' | null {
  for (const event of [...events].reverse()) {
    const payload = event.payload as { authoredBy?: unknown; key?: unknown } | null;
    if (event.type === PLAN_EDITED_EVENT) {
      return 'human';
    }
    if (event.type === PLAN_PROPOSED_EVENT) {
      return payload?.authoredBy === 'human' ? 'human' : 'model';
    }
    if (event.type === 'stage.succeeded' && payload?.key === 'plan') {
      return 'model';
    }
  }
  return null;
}

/** One plan change a human made, oldest first: what they asked for and the plan it produced. */
export interface PlanChange {
  revision: number;
  feedback: string;
  previousPlan: string;
  plan: string | null;
}

/**
 * The plan's history from the run's events: each `agent_path.revised` (the instruction and the plan it
 * replaced) paired with the `agent_path.replanned` that followed it. A revise with no replanned event
 * afterwards is shown with `plan: null` — the re-plan did not finish, and saying so is the honest read.
 */
export function planChanges(events: readonly Event[]): PlanChange[] {
  const changes: PlanChange[] = [];
  for (const event of events) {
    const payload = event.payload as
      | { revision?: unknown; feedback?: unknown; previousPlan?: unknown; plan?: unknown }
      | null;
    if (event.type === REVISED_EVENT) {
      changes.push({
        revision: typeof payload?.revision === 'number' ? payload.revision : changes.length + 1,
        feedback: typeof payload?.feedback === 'string' ? payload.feedback : '',
        previousPlan: typeof payload?.previousPlan === 'string' ? payload.previousPlan : '',
        plan: null,
      });
      continue;
    }
    if (event.type === REPLANNED_EVENT && typeof payload?.plan === 'string') {
      const target = [...changes].reverse().find((change) => change.plan === null);
      if (target !== undefined) {
        target.plan = payload.plan;
      }
    }
  }
  return changes;
}

/** True when the plan stage recorded that a human wrote the plan, rather than the planner. */
export function planWasAuthoredByHuman(events: readonly Event[]): boolean {
  return newestPlanAuthor(events) === 'human';
}

/**
 * The **Plan** tab: what the planner produced, who wrote the plan the coder will build from, and every
 * change a human made.
 *
 * While an `agent_path.clarification` approval is pending the text is a textarea, because a human can still
 * change it — that is what the approval is for. Once the plan stage succeeded and nothing is pending the tab
 * is read-only: the coder already has the text, and editing it here would change nothing while appearing to.
 */
function PlanPanel({
  events,
  clarifying,
}: {
  events: readonly Event[];
  clarifying: boolean;
}): ReactElement {
  const plan = recordedPlan(events);
  const changes = planChanges(events);
  const byHuman = planWasAuthoredByHuman(events);
  // The operator's own plan when they wrote one, so the textarea opens on their text rather than the
  // planner's text it replaced.
  const edited = [...events].reverse().find((event) => event.type === PLAN_EDITED_EVENT);
  const authoredText = (edited?.payload as { plan?: unknown } | null)?.plan;
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (typeof authoredText === 'string' ? authoredText : (plan ?? ''));
  return (
    <section className="card" aria-label="plan">
      <div className="card-head">
        <h2>Plan</h2>
        <Pill tone={byHuman ? 'violet' : 'info'}>{byHuman ? 'authored by you' : 'authored by the planner'}</Pill>
      </div>
      {plan === null ? (
        <p className="muted">no plan yet — the planner has not run.</p>
      ) : clarifying ? (
        <>
          <p className="muted">
            A clarification approval is pending, so this plan can still be changed. Edit the text here and
            use <strong>Edit plan</strong> in the approvals tab, or ask for a revision there.
          </p>
          <textarea
            value={shown}
            onChange={(event) => setDraft(event.target.value)}
            rows={16}
            aria-label="plan draft"
            style={{ width: '100%', fontFamily: 'monospace' }}
          />
        </>
      ) : (
        <pre className="detail" aria-label="plan text">
          {plan}
        </pre>
      )}
      {changes.length === 0 ? null : (
        <div style={{ marginTop: 18 }}>
          <h3>Revisions</h3>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>What you asked for</th>
                <th>Plan it produced</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change) => (
                <tr key={change.revision}>
                  <td>{change.revision}</td>
                  <td>{change.feedback}</td>
                  <td>
                    {change.plan === null ? (
                      <span className="muted">no re-plan was recorded</span>
                    ) : (
                      <details>
                        <summary>show the plan</summary>
                        <pre className="detail">{change.plan}</pre>
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/**
 * A stage's `detail` is prose (a plan, a summary, a failure reason) and is shown as text; the rest of
 * the payload stays JSON. Escaped in a JSON string, a multi-line plan reads as one unbroken line.
 */
function EventPayload({ payload }: { payload: unknown }): ReactElement {
  if (
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as { detail?: unknown }).detail === 'string'
  ) {
    const { detail, ...rest } = payload as { detail: string } & Record<string, unknown>;
    return (
      <div>
        <pre>{JSON.stringify(rest, null, 2)}</pre>
        <pre className="detail">{detail}</pre>
      </div>
    );
  }
  return <pre>{JSON.stringify(payload, null, 2)}</pre>;
}

/** What the run spent on models, in total and per stage, from its `model.usage` events. */
function UsagePanel({ usage }: { usage: RunUsage }): ReactElement {
  const count = (value: number): string => value.toLocaleString('en-US');
  return (
    <section className="card" aria-label="model usage" style={{ marginTop: 20 }}>
      <h2>Model usage</h2>
      <p>
        <strong>{formatUsd(usage.costUsd)}</strong> over {usage.calls} call
        {usage.calls === 1 ? '' : 's'} · {count(usage.tokensIn)} tokens in (
        {count(usage.cachedTokensIn)} cached) · {count(usage.tokensOut)} out
      </p>
      {usage.unknownCalls > 0 ? (
        <p className="muted">
          The cost of {usage.unknownCalls} call{usage.unknownCalls === 1 ? ' was' : 's was'} not
          reported, so the total above leaves {usage.unknownCalls === 1 ? 'it' : 'them'} out.
        </p>
      ) : null}
      <table>
        <thead>
          <tr>
            <th>Stage</th>
            <th>Calls</th>
            <th>Cost</th>
            <th>Tokens in</th>
            <th>Tokens out</th>
          </tr>
        </thead>
        <tbody>
          {usage.byStage.map((stage) => (
            <tr key={stage.stage}>
              <td>{stage.stage}</td>
              <td>{stage.calls}</td>
              <td>{formatUsd(stage.costUsd)}</td>
              <td>{count(stage.tokensIn)}</td>
              <td>{count(stage.tokensOut)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The title of the newest scope this run adopted, or null — read from its `research.scope_adopted` events. */
export function adoptedScopeTitle(events: readonly Event[]): string | null {
  for (const event of [...events].reverse()) {
    if (event.type === SCOPE_ADOPTED_EVENT) {
      const title = (event.payload as { title?: unknown } | null)?.title;
      return typeof title === 'string' ? title : 'untitled scope';
    }
  }
  return null;
}

/**
 * A research run whose brief an operator approved can be built as its own run. The new run carries no
 * specification of its own: the worker reads this run's approved brief back and refuses unless the
 * approval names that exact text, so the button cannot build anything other than what was approved.
 */
function BuildFromScope({ runId, title }: { runId: string; title: string }): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const build = useMutation({
    mutationFn: () => client.createRun({ kind: 'build', stages: adoptedScopeStages(runId) }),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      void navigate(`/runs/${encodeURIComponent(created)}`);
    },
  });
  return (
    <section className="card" aria-label="approved scope" style={{ marginTop: 20 }}>
      <h2>Approved scope</h2>
      <p>
        <strong>{title}</strong> was approved and adopted. Building it starts a new run of the agent
        path whose only specification is this brief.
      </p>
      {build.isError ? <ErrorNote error={build.error} /> : null}
      <button
        type="button"
        className="btn primary"
        disabled={build.isPending}
        onClick={() => build.mutate()}
      >
        Build from this scope
      </button>
    </section>
  );
}

/** How an adaptive run was routed, what made it climb, and how it ended, from its outcome event. */
function OrchestrationPanel({ orchestration }: { orchestration: RunOrchestration }): ReactElement {
  const unknown = (value: string | null): string => value ?? 'unknown';
  return (
    <section className="card" aria-label="orchestration" style={{ marginTop: 20 }}>
      <h2>Orchestration</h2>
      <p>
        Routed <strong>{unknown(orchestration.strategy)}</strong> by{' '}
        {unknown(orchestration.routerVersion)} · ended{' '}
        <strong>{unknown(orchestration.finalStrategy)}</strong> · outcome{' '}
        <strong>{unknown(orchestration.outcome)}</strong> · revisions{' '}
        {orchestration.revisionsUsed ?? 'unknown'}
      </p>
      {orchestration.reasons.length > 0 ? (
        <ul>
          {orchestration.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {orchestration.escalations.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>Climb</th>
              <th>Trigger</th>
              <th>Attempt</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {orchestration.escalations.map((escalation, index) => (
              <tr key={index}>
                <td>
                  {escalation.from} → {escalation.to}
                </td>
                <td>{escalation.trigger}</td>
                <td>{escalation.attempt ?? '—'}</td>
                <td>{escalation.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">No escalation: the run stayed on the route it was given.</p>
      )}
      {orchestration.anomalies.length > 0 ? (
        <p>
          Anomalies:{' '}
          {orchestration.anomalies
            .map((anomaly) => `${anomaly.kind} at attempt ${anomaly.attempt ?? '?'}`)
            .join('; ')}
        </p>
      ) : null}
      {orchestration.stopReason !== null ? (
        <p>
          Stopped: <strong>{orchestration.stopReason}</strong>
        </p>
      ) : null}
      {orchestration.failureCause !== null ? (
        <pre className="detail">{orchestration.failureCause}</pre>
      ) : null}
      {orchestration.decisions > 1 ? (
        <p className="muted">
          The path decided this run {orchestration.decisions} times (a stage was retried); the
          newest is shown.
        </p>
      ) : null}
    </section>
  );
}

/**
 * The mockup's *Execution pipeline*: the five phases, derived from the stage keys this run actually
 * carries. A phase with no matching stage prints an em dash and stays out of the progress fraction.
 */
function ExecutionPipeline({
  events,
  status,
}: {
  events: readonly Event[];
  status: string;
}): ReactElement {
  const progress = phaseProgress(events, status);
  const carried = progress.filter((entry) => entry.state !== 'absent');
  return (
    <section className="card" aria-label="execution pipeline">
      <div className="card-head">
        <h2>Execution pipeline</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          {carried.filter((entry) => entry.state === 'done').length} of {carried.length} phase
          {carried.length === 1 ? '' : 's'} complete
        </span>
      </div>
      <Stepper progress={progress} />
      <div style={{ marginTop: 22 }}>
        <Progress fraction={phaseFraction(progress)} />
      </div>
    </section>
  );
}

/**
 * The mockup's *Run summary*. Every figure is read from what the run recorded: elapsed time between
 * its own timestamps, the summed `model.usage` cost, the files its events name, and the check results
 * its `test` stage reported. A figure the run did not record is an em dash, never a zero.
 */
function RunSummary({
  status,
  startedAt,
  finishedAt,
  usage,
  events,
}: {
  status: RunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  usage: RunUsage | null;
  events: readonly Event[];
}): ReactElement {
  const took = elapsed(startedAt, finishedAt);
  // A file is "changed" when an event names it: the agent path records the paths it touched.
  const files = new Set<string>();
  for (const event of events) {
    const payload = event.payload;
    if (payload === null || typeof payload !== 'object') {
      continue;
    }
    const record = payload as Record<string, unknown>;
    for (const key of ['files', 'filesChanged']) {
      const value = record[key];
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (typeof entry === 'string') {
            files.add(entry);
          }
        }
      }
    }
  }
  // The test stage's own detail is the only place a pass count is recorded; it is quoted, not parsed
  // into a number, because a run that reported "12/14 passing" did not report a success.
  const testStage = [...events]
    .reverse()
    .find((event) => event.type.startsWith('stage.') && (event.payload as { key?: unknown } | null)?.key === 'test');

  return (
    <section className="card" aria-label="run summary">
      <div className="card-head">
        <h2>Run summary</h2>
        <StatusChip status={status} />
      </div>
      <dl className="kv">
        <div>
          <dt>Elapsed time</dt>
          <dd>{took ?? '—'}</dd>
        </div>
        <div>
          <dt>Model cost</dt>
          <dd>{usage === null ? '—' : formatUsd(usage.costUsd)}</dd>
        </div>
        <div>
          <dt>Model calls</dt>
          <dd>{usage === null ? '—' : String(usage.calls)}</dd>
        </div>
        <div>
          <dt>Files named</dt>
          <dd>{files.size === 0 ? '—' : String(files.size)}</dd>
        </div>
        <div>
          <dt>Checks</dt>
          <dd
            title={
              typeof (testStage?.payload as { detail?: unknown } | null)?.detail === 'string'
                ? (testStage?.payload as { detail: string }).detail
                : undefined
            }
          >
            {testStage === undefined
              ? '—'
              : testStage.type === 'stage.succeeded'
                ? 'passed'
                : testStage.type === 'stage.failed'
                  ? 'failed'
                  : 'unresolved'}
          </dd>
        </div>
      </dl>
      <p className="muted" style={{ margin: '12px 0 0', fontSize: 12 }}>
        Operator controls: a run cannot be paused or stopped through this API. Use the kill switch on
        System Health to stop the engine starting further work.
      </p>
    </section>
  );
}

/**
 * Whether this run may be deployed, and why not when it may not.
 *
 * The rule is the one `build-handler.ts` enforces in the worker, surfaced *before* the click rather than
 * after it: only a `succeeded` run whose work an independent reviewer accepted has anything to package.
 * Stating it here is the whole point of the card — a button that would certainly fail is worse than a
 * reason, because it teaches the operator that the control is broken rather than that the run is not
 * ready.
 *
 * `reviewAccepted` is read from the run's own `review` stage, which is the last thing the agent path
 * recorded about it. `null` means the run recorded no review stage at all (a run built some other way),
 * and the reason says so instead of guessing either way.
 */
export function deployability(
  status: RunStatus,
  events: readonly Event[],
): { allowed: true } | { allowed: false; reason: string } {
  if (status !== 'succeeded') {
    const why =
      status === 'failed'
        ? 'the run failed, so nothing it wrote was accepted'
        : status === 'unresolved'
          ? 'the run is unresolved, so there is nothing verified to ship'
          : 'the run has not finished';
    return { allowed: false, reason: `${why} — only a succeeded run can be deployed` };
  }
  const review = [...events]
    .reverse()
    .find(
      (event) =>
        event.type.startsWith('stage.') &&
        (event.payload as { key?: unknown } | null)?.key === 'review',
    );
  if (review === undefined) {
    return {
      allowed: false,
      reason:
        'this run recorded no review stage, so no independent acceptance exists to package; build-image refuses work with no accepted review',
    };
  }
  if (review.type !== 'stage.succeeded') {
    return {
      allowed: false,
      reason: `the review did not accept the work (${review.type.replace('stage.', '')}), so build-image would refuse to package it`,
    };
  }
  return { allowed: true };
}

/** The most recent deployment of this run, or null. The API answers newest-first. */
function currentDeployment(deployments: readonly Deployment[]): Deployment | null {
  return deployments[0] ?? null;
}

/**
 * The Deployment card: what this run has deployed, in what state, and the one control that starts a
 * deploy.
 *
 * Every figure is the deployment record's own. In particular the state is the **deployment's** state, not
 * the run's: `blocked` (waiting on a human), `rejected` (refused before any effect) and `unresolved`
 * (nobody established what happened) are three different facts, and collapsing any of them into "failed"
 * is the mistake `DEPLOYMENT_STATES` exists to prevent. The reason is shown whenever the state is not
 * `succeeded`, because that is the field that says *why*.
 *
 * The button starts a **release run**; it does not deploy synchronously and cannot approve anything. A
 * deploy that needs an approval will land in the Approvals inbox, and this card follows it there through
 * the `deployment.*` events on the live stream — the same `/api/stream` every other card reads.
 */
function DeploymentCard({
  runId,
  status,
  events,
  productId,
}: {
  runId: string;
  status: RunStatus;
  events: readonly Event[];
  productId: string | null;
}): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const deployments = useQuery({
    // Read by **product**, not by run: a deploy starts its own release run, so this run's own records would
    // read "not deployed" while the product it built is live. The newest record is the product's current
    // state, whichever run performed it.
    queryKey: ['project', productId, 'deployments'],
    queryFn: () => client.projectDeployments(productId ?? ''),
    // Nothing to ask about when the run belongs to no product, and no deployment wiring is a 404 that will
    // not change by asking again.
    enabled: productId !== null,
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
  const allowed = deployability(status, events);

  // A project id is what makes a deployment record addressable and what `/apps/<id>/` resolves, so a run
  // without one cannot be deployed however succeeded it is. Said plainly rather than discovered later.
  const noProduct = productId === null;
  const blockedReason = allowed.allowed
    ? noProduct
      ? 'this run carries no product id, so it belongs to no project to deploy'
      : null
    : allowed.reason;

  const deploy = useMutation({
    mutationFn: () => client.deploy(runId, { service: 'product', environment: 'staging' }),
    onSuccess: async (started) => {
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      // The new run is where the deploy happens, so that is where the operator should watch it.
      void navigate(`/runs/${encodeURIComponent(started.runId)}`);
    },
  });

  const wired = !(deployments.error instanceof ApiError && deployments.error.status === 404);
  const latest = currentDeployment(deployments.data ?? []);

  return (
    <section className="card" aria-label="deployment" style={{ marginTop: 20 }}>
      <div className="card-head">
        <h2>Deployment</h2>
        {latest === null ? (
          <Pill tone="idle">not deployed</Pill>
        ) : (
          <Pill tone={latest.state === 'succeeded' ? 'ok' : latest.state === 'failed' ? 'danger' : 'warn'}>
            {latest.state}
          </Pill>
        )}
      </div>

      {!wired ? (
        <p className="muted">
          This deployment has no deployment wiring, so a deploy cannot be requested from here.
        </p>
      ) : null}

      {deployments.isError && wired ? (
        <ErrorNote error={deployments.error} />
      ) : latest === null ? (
        <p className="muted">
          {deployments.isPending ? 'Loading…' : 'Nothing has been deployed from this run yet.'}
        </p>
      ) : (
        <dl className="kv">
          <div>
            <dt>Deployment</dt>
            <dd className="mono">{latest.deploymentId}</dd>
          </div>
          <div>
            <dt>State</dt>
            <dd>{latest.state}</dd>
          </div>
          <div>
            <dt>Environment</dt>
            <dd>{latest.target.environment}</dd>
          </div>
          <div>
            <dt>Release</dt>
            <dd className="mono">{latest.release.releaseId}</dd>
          </div>
          <div>
            <dt>Updated</dt>
            <dd>
              <Time at={latest.updatedAt} />
            </dd>
          </div>
          {latest.state === 'succeeded' ? (
            <div>
              <dt>Open</dt>
              <dd>
                <Link to={`/apps/${encodeURIComponent(latest.target.projectId)}/`}>
                  /apps/{latest.target.projectId}/
                </Link>
              </dd>
            </div>
          ) : null}
        </dl>
      )}

      {latest !== null && latest.state !== 'succeeded' && latest.reason !== null ? (
        <p>
          <strong>Why:</strong> {latest.reason}
        </p>
      ) : null}

      {deploy.isError ? <ErrorNote error={deploy.error} /> : null}

      <div style={{ marginTop: 12 }}>
        <button
          type="button"
          className="btn primary"
          disabled={blockedReason !== null || deploy.isPending || !wired}
          title={blockedReason ?? undefined}
          onClick={() => deploy.mutate()}
        >
          {deploy.isPending ? 'Starting…' : 'Deploy to staging'}
        </button>
      </div>
      {blockedReason !== null ? (
        <p className="muted" style={{ fontSize: 12 }}>
          {blockedReason}
        </p>
      ) : (
        <p className="muted" style={{ fontSize: 12 }}>
          Starts a release run that packages this run&rsquo;s reviewed workspace and deploys the image it
          builds. The deploy needs a policy allowance for <code>deploy</code> and an approval naming
          &ldquo;deploy product to staging&rdquo;; it appears in the Approvals inbox when it reaches that
          gate.
        </p>
      )}
    </section>
  );
}

export function RunDetailPage(): ReactElement {
  const client = useClient();
  const runId = useParams().runId ?? '';
  const [tab, setTab] = useState<Tab>('timeline');
  const run = useQuery({ queryKey: ['run', runId], queryFn: () => client.getRun(runId) });
  const events = useQuery({
    queryKey: ['run', runId, 'events'],
    queryFn: () => client.runEvents(runId),
  });
  const approvals = useQuery({
    queryKey: ['run', runId, 'approvals'],
    queryFn: () => client.runApprovals(runId),
  });

  if (run.error instanceof ApiError && run.error.status === 404) {
    return (
      <div className="card empty">
        No run <code>{runId}</code> is recorded. <Link to="/">Back to runs</Link>
      </div>
    );
  }
  if (run.isError) {
    return <ErrorNote error={run.error} />;
  }
  if (run.data === undefined) {
    return <p className="muted">Loading…</p>;
  }
  const data = run.data;
  const pending = (approvals.data ?? []).filter((approval) => approval.decidedAt === null).length;
  // The plan is still editable only while the gate that guards it is open. A decided clarification, or a
  // run whose plan stage succeeded with nobody asked, has a plan the coder already holds.
  const clarifying = (approvals.data ?? []).some(
    (approval) => approval.decidedAt === null && approval.gateKey === CLARIFICATION_GATE,
  );
  const usage = summarizeUsage(events.data ?? []);
  const orchestration = summarizeOrchestration(events.data ?? []);
  // A product run builds its own scope in the same run, so it is offered only for the others.
  const scope = data.kind === 'product' ? null : adoptedScopeTitle(events.data ?? []);

  return (
    <>
      <div className="page-head">
        <div>
          <p>
            <Link to="/projects">Projects</Link> / <Link to="/runs">Runs</Link> /
          </p>
          <h1>Run details</h1>
          <p>
            Inspect execution progress, stage output, logs and operator controls.
          </p>
        </div>
        <div className="page-head-actions">
          <span className="search-pill" aria-hidden="true">
            ⌕ Search projects, runs, knowledge…
          </span>
        </div>
      </div>

      <div className="card highlight">
        <div className="card-head" style={{ marginBottom: 6 }}>
          <div>
            <h2 className="mono" style={{ marginBottom: 4 }}>
              {data.runId}
            </h2>
            <span className="muted" style={{ fontSize: 12 }}>
              {data.kind} · started <Time at={data.startedAt ?? data.requestedAt} /> by {data.actor}
              {data.productId === null ? '' : ` · ${data.productId}`}
            </span>
          </div>
          <StatusChip status={data.status} />
        </div>
      </div>

      {data.status === 'unresolved' ? (
        <div className="banner danger">
          This run's outcome is unknown: an effect may or may not have been applied. Check the
          timeline before re-running anything.
        </div>
      ) : null}

      <div style={{ marginTop: 18 }}>
        <ExecutionPipeline events={events.data ?? []} status={data.status} />
      </div>

      <div className="home-grid">
        <div className="stack">
          {usage === null ? null : <UsagePanel usage={usage} />}
          {orchestration === null ? null : <OrchestrationPanel orchestration={orchestration} />}
          {scope === null ? null : <BuildFromScope runId={data.runId} title={scope} />}
          <DeploymentCard
            runId={data.runId}
            status={data.status}
            events={events.data ?? []}
            productId={data.productId}
          />
        </div>
        <div className="stack">
          <RunSummary
            status={data.status}
            startedAt={data.startedAt}
            finishedAt={data.finishedAt}
            usage={usage}
            events={events.data ?? []}
          />
          <section className="card">
            <h2>Details</h2>
            <dl className="kv">
              <div>
                <dt>Product</dt>
                <dd>{data.productId ?? '—'}</dd>
              </div>
              <div>
                <dt>Requested</dt>
                <dd>
                  <Time at={data.requestedAt} />
                </dd>
              </div>
              <div>
                <dt>Finished</dt>
                <dd>
                  <Time at={data.finishedAt} />
                </dd>
              </div>
              <div>
                <dt>Attempt</dt>
                <dd>{data.attempt ?? '—'}</dd>
              </div>
              <div>
                <dt>Reason</dt>
                <dd>{data.reason ?? '—'}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>

      <div className="tabs" role="group" aria-label="run sections" style={{ marginTop: 22 }}>
        <button
          type="button"
          className="tab"
          aria-pressed={tab === 'timeline'}
          onClick={() => setTab('timeline')}
        >
          timeline ({events.data?.length ?? '…'})
        </button>
        <button
          type="button"
          className="tab"
          aria-pressed={tab === 'approvals'}
          onClick={() => setTab('approvals')}
        >
          approvals{pending > 0 ? ` (${pending} pending)` : ''}
        </button>
        <button
          type="button"
          className="tab"
          aria-pressed={tab === 'plan'}
          onClick={() => setTab('plan')}
        >
          plan
        </button>
      </div>

      {tab === 'timeline' ? (
        events.isError ? (
          <ErrorNote error={events.error} />
        ) : (events.data ?? []).length === 0 ? (
          <div className="card empty">
            {events.isPending ? 'Loading…' : 'No events recorded for this run yet.'}
          </div>
        ) : (
          <div className="home-grid" style={{ marginTop: 0 }}>
            {/* The mockup's *Live execution log*: the readable line for each event. */}
            <section className="card" aria-label="live execution log">
              <div className="card-head">
                <h2>Live execution log</h2>
                <Pill tone="info">{events.data?.length ?? 0} events</Pill>
              </div>
              <ol className="log">
                {[...(events.data ?? [])].reverse().slice(0, 20).map((event) => {
                  const line = describeEvent(event);
                  return (
                    <li key={event.seq}>
                      <span className="stamp">
                        {new Date(line.at).toLocaleTimeString(undefined, {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                      <span className={line.tone === 'warn' ? 'warn' : undefined}>{line.text}</span>
                    </li>
                  );
                })}
              </ol>
            </section>

            {/* The raw record, which the readable line summarises and must never replace. */}
            <section className="card" aria-label="event timeline">
              <h2>Recorded events</h2>
              <ol className="timeline">
                {(events.data ?? []).map((event) => (
                  <li key={event.seq}>
                    <span className="mono muted">#{event.seq}</span>
                    <span>
                      <strong>{event.type}</strong>
                      <br />
                      <small className="muted">
                        <Time at={event.at} /> · {event.actor}
                      </small>
                    </span>
                    <EventPayload payload={event.payload} />
                  </li>
                ))}
              </ol>
            </section>
          </div>
        )
      ) : tab === 'plan' ? (
        <PlanPanel events={events.data ?? []} clarifying={clarifying} />
      ) : approvals.isError ? (
        <ErrorNote error={approvals.error} />
      ) : (approvals.data ?? []).length === 0 ? (
        <div className="card empty">No approvals raised for this run.</div>
      ) : (
        <div className="stack">
          {(approvals.data ?? []).map((approval) => (
            <ApprovalCard key={approval.id} approval={approval} showRun={false} />
          ))}
        </div>
      )}
    </>
  );
}
