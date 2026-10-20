import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { SCOPE_ADOPTED_EVENT, adoptedScopeStages } from '@buildasaas/contracts';
import type { Event } from '@buildasaas/contracts';

import { ApiError } from '../api/client';
import { useClient } from '../api/context';
import { ApprovalCard, ErrorNote, StatusChip, Time } from '../components';
import { summarizeOrchestration } from '../orchestration';
import type { RunOrchestration } from '../orchestration';
import { formatUsd, summarizeUsage } from '../usage';
import type { RunUsage } from '../usage';

type Tab = 'timeline' | 'approvals';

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
  const usage = summarizeUsage(events.data ?? []);
  const orchestration = summarizeOrchestration(events.data ?? []);
  // A product run builds its own scope in the same run, so it is offered only for the others.
  const scope = data.kind === 'product' ? null : adoptedScopeTitle(events.data ?? []);

  return (
    <>
      <div className="page-head">
        <div>
          <p>
            <Link to="/">Runs</Link> /
          </p>
          <h1 className="mono">{data.runId}</h1>
        </div>
        <StatusChip status={data.status} />
      </div>
      {data.status === 'unresolved' ? (
        <div className="banner danger">
          This run's outcome is unknown: an effect may or may not have been applied. Check the
          timeline before re-running anything.
        </div>
      ) : null}
      <dl className="card meta">
        <div>
          <dt>Kind</dt>
          <dd>{data.kind}</dd>
        </div>
        <div>
          <dt>Actor</dt>
          <dd>{data.actor}</dd>
        </div>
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
          <dt>Started</dt>
          <dd>
            <Time at={data.startedAt} />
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
      {usage === null ? null : <UsagePanel usage={usage} />}
      {orchestration === null ? null : <OrchestrationPanel orchestration={orchestration} />}
      {scope === null ? null : <BuildFromScope runId={data.runId} title={scope} />}

      <div className="tabs" role="group" aria-label="run sections" style={{ marginTop: 20 }}>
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
      </div>

      {tab === 'timeline' ? (
        events.isError ? (
          <ErrorNote error={events.error} />
        ) : (events.data ?? []).length === 0 ? (
          <div className="card empty">
            {events.isPending ? 'Loading…' : 'No events recorded for this run yet.'}
          </div>
        ) : (
          <ol className="card timeline" style={{ padding: 0 }}>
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
        )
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
