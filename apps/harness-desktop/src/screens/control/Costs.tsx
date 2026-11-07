import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';

import type { Run, RunStatus } from '@buildasaas/contracts';

import type { ControlSettings, ProviderConfig } from '../../../shared/ipc.js';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  InlineNote,
  Page,
  Section,
  Skeleton,
  Stat,
  useToast,
} from '../../components/ui.js';
import {
  useControlRuns,
  useRunEvents,
  useServiceActions,
  useServiceStatus,
} from '../../control/hooks.js';
import { summarizeUsage } from '../../control/telemetry.js';
import { fmtNumber, fmtUsd } from '../../format.js';
import { useSaveSettings, useSettings } from '../../hooks.js';
import {
  BudgetFields,
  ProviderPriceFields,
  priceOf,
  validateCosts,
} from './control-cost-fields.js';
import type { PriceKey } from './control-cost-fields.js';
import { ConfirmDialog, errorMessage, fmtWhen } from './control-kit.js';

/** One run's known spend, as its own `model.usage` events report it. */
interface RunSpendValue {
  costUsd: number;
  calls: number;
  unknownCalls: number;
  tokensIn: number;
  tokensOut: number;
}

const PRICE_COLUMNS: readonly { key: PriceKey; label: string }[] = [
  { key: 'priceIn', label: 'Input' },
  { key: 'priceOut', label: 'Output' },
  { key: 'priceCachedIn', label: 'Cached input' },
];

function statusTone(status: RunStatus): 'ok' | 'danger' | 'warn' | 'info' | 'neutral' {
  switch (status) {
    case 'succeeded':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'unresolved':
      return 'warn';
    case 'running':
      return 'info';
    case 'pending':
      return 'neutral';
  }
}

function priceText(value: number | null): string {
  return value === null ? 'unknown' : fmtUsd(value);
}

/**
 * One row of the spend table. The hook lives here, once per run, so the list can be any length
 * without changing how many hooks the page renders.
 *
 * `undefined` means the events have not been read yet; `null` means the run recorded no model usage
 * at all. Neither is the same as a cost of zero.
 */
function RunSpend({
  run,
  onSpend,
}: {
  run: Run;
  onSpend: (runId: string, spend: RunSpendValue | null) => void;
}): ReactElement {
  const events = useRunEvents(run.runId);
  const usage = useMemo(
    () => (events.data === undefined ? undefined : summarizeUsage(events.data)),
    [events.data],
  );
  const spend = useMemo<RunSpendValue | null | undefined>(() => {
    if (usage === undefined) {
      return undefined;
    }
    if (usage === null) {
      return null;
    }
    return {
      costUsd: usage.costUsd,
      calls: usage.calls,
      unknownCalls: usage.unknownCalls,
      tokensIn: usage.tokensIn,
      tokensOut: usage.tokensOut,
    };
  }, [usage]);

  useEffect(() => {
    if (spend !== undefined) {
      onSpend(run.runId, spend);
    }
  }, [run.runId, spend, onSpend]);

  const note = events.isError
    ? 'the run’s events could not be read'
    : events.isPending || usage === undefined
      ? 'reading events…'
      : usage === null
        ? 'no model usage was recorded for this run'
        : `${fmtNumber(usage.tokensIn)} in / ${fmtNumber(usage.tokensOut)} out`;

  return (
    <tr>
      <td className="mono">
        <Link to={`/runs/${encodeURIComponent(run.runId)}`}>{run.runId}</Link>
      </td>
      <td>
        <Chip tone={statusTone(run.status)}>{run.status}</Chip>
      </td>
      <td>{fmtWhen(run.requestedAt)}</td>
      <td className="num">{usage === undefined || usage === null ? '—' : String(usage.calls)}</td>
      <td className="num">{usage === undefined || usage === null ? '—' : fmtUsd(usage.costUsd)}</td>
      <td className="num">
        {usage === undefined || usage === null ? '—' : String(usage.unknownCalls)}
      </td>
      <td className="muted small">{note}</td>
    </tr>
  );
}

/**
 * Cost control. Two separate things are shown and kept apart: the prices and limits the worker is
 * configured with, and what the ten most recent runs actually reported. The spend total is summed
 * here from those ten runs' own `model.usage` events — the API has no aggregate, and this page does
 * not pretend it has one.
 */
export function CostsPage(): ReactElement {
  const settings = useSettings();
  const save = useSaveSettings();
  const runs = useControlRuns();
  const services = useServiceActions();
  const serviceStatus = useServiceStatus();
  const { notify } = useToast();
  const [form, setForm] = useState<ControlSettings | null>(null);
  const [numberIssues, setNumberIssues] = useState<Record<string, string>>({});
  const [spend, setSpend] = useState<Record<string, RunSpendValue | null>>({});
  const [needsRestart, setNeedsRestart] = useState(false);
  const [restartOpen, setRestartOpen] = useState(false);

  useEffect(() => {
    if (settings.data !== undefined && form === null) {
      setForm(settings.data.control);
    }
  }, [settings.data, form]);

  const latest = useMemo(() => {
    const list = runs.data === undefined ? [] : [...runs.data];
    list.sort((left, right) => Date.parse(right.requestedAt) - Date.parse(left.requestedAt));
    return list.slice(0, 10);
  }, [runs.data]);

  const reportSpend = useCallback((runId: string, value: RunSpendValue | null): void => {
    setSpend((current) => {
      const existing = current[runId];
      if (existing === value) {
        return current;
      }
      if (
        existing !== undefined &&
        existing !== null &&
        value !== null &&
        existing.costUsd === value.costUsd &&
        existing.calls === value.calls &&
        existing.unknownCalls === value.unknownCalls &&
        existing.tokensIn === value.tokensIn &&
        existing.tokensOut === value.tokensOut
      ) {
        return current;
      }
      return { ...current, [runId]: value };
    });
  }, []);

  // A run that falls out of the ten must not keep contributing to the total.
  useEffect(() => {
    const ids = new Set(latest.map((run) => run.runId));
    setSpend((current) => {
      const stale = Object.keys(current).filter((id) => !ids.has(id));
      if (stale.length === 0) {
        return current;
      }
      const next = { ...current };
      for (const id of stale) {
        delete next[id];
      }
      return next;
    });
  }, [latest]);

  const totals = useMemo(() => {
    let costUsd = 0;
    let calls = 0;
    let unknownCalls = 0;
    let measured = 0;
    let withoutUsage = 0;
    for (const value of Object.values(spend)) {
      if (value === null) {
        withoutUsage += 1;
        continue;
      }
      measured += 1;
      costUsd += value.costUsd;
      calls += value.calls;
      unknownCalls += value.unknownCalls;
    }
    return { costUsd, calls, unknownCalls, measured, withoutUsage };
  }, [spend]);

  const reportNumberIssue = useCallback((key: string, message: string | null): void => {
    setNumberIssues((current) => {
      if (message === null) {
        if (current[key] === undefined) {
          return current;
        }
        const next = { ...current };
        delete next[key];
        return next;
      }
      if (current[key] === message) {
        return current;
      }
      return { ...current, [key]: message };
    });
  }, []);

  const errors: Record<string, string> = form === null ? {} : { ...validateCosts(form), ...numberIssues };

  const saveNow = (): void => {
    if (form === null) {
      return;
    }
    if (Object.keys(errors).length > 0) {
      notify({
        title: 'Nothing was saved',
        message: 'Fix the fields marked in red first — the form keeps what you typed.',
        tone: 'warn',
      });
      return;
    }
    save.mutate(
      { control: form },
      {
        onSuccess: (saved) => {
          setForm(saved.control);
          setNeedsRestart(true);
          notify({
            title: 'Cost settings saved',
            message: 'The worker reads prices and limits at start — restart it to apply them.',
          });
        },
        onError: (caught) => {
          notify({ title: 'Costs were not saved', message: errorMessage(caught), tone: 'danger' });
        },
      },
    );
  };

  const restartWorker = (): void => {
    services.restartWorker.mutate(undefined, {
      onSuccess: () => {
        setRestartOpen(false);
        setNeedsRestart(false);
        notify({ title: 'Worker restarted', message: 'It now runs with the saved prices and limits.' });
      },
      onError: (caught) => {
        notify({
          title: 'The worker did not restart',
          message: errorMessage(caught),
          tone: 'danger',
        });
      },
    });
  };

  if (settings.isPending) {
    return (
      <Page eyebrow="Cost control" title="Costs" description="Model prices, spending limits and what runs spent.">
        <Skeleton lines={6} label="Loading cost settings" />
      </Page>
    );
  }
  if (settings.isError || form === null) {
    return (
      <Page eyebrow="Cost control" title="Costs" description="Model prices, spending limits and what runs spent.">
        <ErrorState
          title="Cost settings could not be loaded"
          message={
            settings.isError
              ? errorMessage(settings.error)
              : 'No control settings were returned, so there is nothing to edit.'
          }
          onRetry={() => void settings.refetch()}
        />
      </Page>
    );
  }

  const providers: readonly { slot: 'model' | 'reviewModel'; label: string; config: ProviderConfig }[] =
    [
      { slot: 'model', label: 'Model', config: form.model },
      { slot: 'reviewModel', label: 'Review model', config: form.reviewModel },
    ];

  return (
    <Page
      eyebrow="Cost control"
      title="Costs"
      description="Model prices, spending limits and what the newest runs reported. No key or spend aggregate is invented here."
      actions={
        <>
          <Button icon="refresh" onClick={() => void runs.refetch()}>
            Refresh runs
          </Button>
          <Button icon="check" variant="primary" loading={save.isPending} onClick={saveNow}>
            Save costs
          </Button>
        </>
      }
    >
      <div className="stat-grid">
        <Stat
          label="Cost cap"
          value={form.costCapUsd === null ? 'no cap' : fmtUsd(form.costCapUsd)}
          tone={form.costCapUsd === null ? 'neutral' : 'info'}
          icon="shield"
          note="per model route, not across routes; a route stops when its own spend reaches this"
        />
        <Stat
          label="Per-run budget"
          value={form.runBudgetUsd === null ? 'no limit' : fmtUsd(form.runBudgetUsd)}
          tone={form.runBudgetUsd === null ? 'neutral' : 'info'}
          icon="activity"
          note="the most one run may spend"
        />
        <Stat
          label="Known spend, listed runs"
          value={fmtUsd(totals.costUsd)}
          tone={totals.costUsd > 0 ? 'warn' : 'neutral'}
          icon="database"
          note={`summed from ${String(totals.measured)} of the ${String(latest.length)} listed run(s)`}
        />
        <Stat
          label="Calls with unknown cost"
          value={String(totals.unknownCalls)}
          tone={totals.unknownCalls > 0 ? 'danger' : 'ok'}
          icon={totals.unknownCalls > 0 ? 'alert' : 'check'}
          note={totals.unknownCalls > 0 ? 'left out of the total, never counted as zero' : 'every call reported a cost'}
        />
      </div>

      <Section
        title="Spend of the latest 10 control runs"
        description="Each run is read from its own model.usage events. The API has no spend endpoint, so this table is the only aggregate this window has."
      >
        {runs.isPending ? <Skeleton lines={4} label="Loading control runs" /> : null}
        {runs.isError ? (
          <ErrorState
            title="Control runs could not be loaded"
            message={errorMessage(runs.error)}
            onRetry={() => void runs.refetch()}
          />
        ) : null}
        {runs.data === undefined ? null : latest.length === 0 ? (
          <EmptyState
            icon="activity"
            title="No control runs yet"
            body="Start a run from the orchestrator or the runs list. Once a run calls a model, its usage is summed here."
          />
        ) : (
          <div className="stack">
            <div className="table-wrap" tabIndex={0}>
              <table>
                <caption className="visually-hidden">
                  Model spend of the ten most recent control runs
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Run</th>
                    <th scope="col">Status</th>
                    <th scope="col">Requested</th>
                    <th scope="col" className="num">
                      Calls
                    </th>
                    <th scope="col" className="num">
                      Known cost
                    </th>
                    <th scope="col" className="num">
                      Unknown cost
                    </th>
                    <th scope="col">Usage</th>
                  </tr>
                </thead>
                <tbody>
                  {latest.map((run) => (
                    <RunSpend key={run.runId} run={run} onSpend={reportSpend} />
                  ))}
                </tbody>
              </table>
            </div>

            <p className="muted small">
              Known spend across the listed runs: <strong>{fmtUsd(totals.costUsd)}</strong> over{' '}
              {String(totals.calls)} model call(s){totals.withoutUsage > 0
                ? `; ${String(totals.withoutUsage)} run(s) recorded no model usage at all`
                : ''}
              .
            </p>
            {totals.unknownCalls > 0 ? (
              <InlineNote tone="danger">
                {String(totals.unknownCalls)} call(s) did not report a cost. Their spend is unknown
                and is <strong>not</strong> included in the total — a total that silently counted
                them as zero would understate what was spent.
              </InlineNote>
            ) : null}
            <InlineNote tone="info">
              This total is summed in this window from the events of the {String(latest.length)}{' '}
              run(s) above. It is not a server-side aggregate and it says nothing about runs outside
              this list.
            </InlineNote>
          </div>
        )}
      </Section>

      <Section
        title="Model prices and limits"
        description="What the worker charges usage at. An empty price means unknown — it is never treated as free."
      >
        <div className="table-wrap" tabIndex={0}>
          <table>
            <caption className="visually-hidden">Configured prices per provider</caption>
            <thead>
              <tr>
                <th scope="col">Provider slot</th>
                <th scope="col">Provider</th>
                <th scope="col">Model</th>
                {PRICE_COLUMNS.map((column) => (
                  <th key={column.key} scope="col" className="num">
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.slot}>
                  <td>{provider.label}</td>
                  <td className="mono">{provider.config.provider || 'not set'}</td>
                  <td className="mono">{provider.config.model || 'not set'}</td>
                  {PRICE_COLUMNS.map((column) => (
                    <td key={column.key} className="num">
                      {priceText(priceOf(provider.config, column.key))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="stack">
          <h3>Model prices</h3>
          <ProviderPriceFields
            control={form}
            which="model"
            onControl={setForm}
            errors={errors}
            onNumberIssue={reportNumberIssue}
          />
          <h3>Review model prices</h3>
          <ProviderPriceFields
            control={form}
            which="reviewModel"
            onControl={setForm}
            errors={errors}
            onNumberIssue={reportNumberIssue}
          />
          <h3>Limits</h3>
          <BudgetFields
            control={form}
            onControl={setForm}
            errors={errors}
            onNumberIssue={reportNumberIssue}
          />
        </div>

        {save.isError ? (
          <InlineNote tone="danger">{errorMessage(save.error)}</InlineNote>
        ) : null}

        <InlineNote tone="warn">
          The worker reads prices, the cost cap and the per-run budget from its environment when it
          starts. Saving here does not change a worker that is already running — restart it (a run in
          progress may be interrupted) or stop and start the services.
        </InlineNote>

        <div className="row">
          <Button
            icon="refresh"
            loading={services.restartWorker.isPending}
            onClick={() => setRestartOpen(true)}
          >
            Restart worker…
          </Button>
          <span className="muted small">
            Current worker state: {serviceStatus?.worker ?? 'unknown'}
            {needsRestart ? ' · there are saved changes waiting for a restart' : ''}
          </span>
        </div>
      </Section>

      <ConfirmDialog
        open={restartOpen}
        title="Restart the worker?"
        description="The worker is stopped and started again so it reads the saved prices and limits."
        confirmLabel="Restart worker"
        busy={services.restartWorker.isPending}
        onConfirm={restartWorker}
        onClose={() => setRestartOpen(false)}
      >
        <p>
          A run the worker is executing right now will be interrupted, and this window cannot promise
          it resumes on its own. Check the runs list first if something is in progress.
        </p>
        <p className="muted small">Current worker state: {serviceStatus?.worker ?? 'unknown'}.</p>
      </ConfirmDialog>
    </Page>
  );
}
