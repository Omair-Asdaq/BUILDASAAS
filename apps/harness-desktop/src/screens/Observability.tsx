import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import type { ConfigurationReport } from '@buildasaas/benchmark/reporter';
import type { Metric, TaskRunRecord } from '@buildasaas/benchmark/types';

import type { RunIndexEntry } from '../../shared/ipc.js';
import {
  Bars,
  Button,
  Card,
  Chip,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  Page,
  Section,
  Select,
  Skeleton,
  Stat,
  Tabs,
  useToast,
} from '../components/ui.js';
import { fmtDate, fmtMs, fmtNumber, fmtPercent, fmtUsd, plural, shortPath } from '../format.js';
import { useCli, useRunDetail, useRuns, useSettings } from '../hooks.js';

function outcomeTone(outcome: TaskRunRecord['outcome']): 'ok' | 'danger' | 'warn' {
  return outcome === 'succeeded' ? 'ok' : outcome === 'failed' ? 'danger' : 'warn';
}

function fmtMetric(metric: Metric): string {
  if (metric.value === null) {
    return '—';
  }
  switch (metric.unit) {
    case 'fraction':
      return fmtPercent(metric.value);
    case 'usd':
      return fmtUsd(metric.value);
    case 'ms':
      return fmtMs(metric.value);
    case 'tokens':
      return fmtNumber(metric.value);
    default:
      return fmtNumber(metric.value, 2);
  }
}

function configKey(configuration: string, ablations: readonly string[]): string {
  return `${configuration}|${[...ablations].sort().join('+')}`;
}

function RunButton({
  run,
  active,
  onClick,
}: {
  run: RunIndexEntry;
  active: boolean;
  onClick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={`run-button${active ? ' active' : ''}`}
      aria-current={active ? 'true' : undefined}
      onClick={onClick}
    >
      <span className="run-top">
        <span className="mono run-id" title={run.relativePath}>
          {shortPath(run.relativePath, 34)}
        </span>
        {run.error === null ? (
          <Chip tone={(run.successRate ?? 0) >= 0.8 ? 'ok' : 'warn'}>{fmtPercent(run.successRate)}</Chip>
        ) : (
          <Chip tone="danger" icon="alert">
            unreadable
          </Chip>
        )}
      </span>
      <span className="run-meta muted small">
        {fmtDate(run.generatedAt)} · {plural(run.runCount, 'run')} · {String(run.failures)} failure(s)
      </span>
      <span className="run-meta muted small">
        {run.executor ?? 'unknown executor'} · {fmtUsd(run.costUsd)}
      </span>
    </button>
  );
}

export function Observability(): ReactElement {
  const navigate = useNavigate();
  const settings = useSettings();
  const runs = useRuns(settings.data?.resultsDir);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = runs.data?.find((run) => run.id === selectedId) ?? runs.data?.[0] ?? null;
  const detail = useRunDetail(selected);
  const cli = useCli();
  const { notify } = useToast();
  const [live, setLive] = useState(false);
  const [config, setConfig] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<'all' | TaskRunRecord['outcome']>('all');
  const [search, setSearch] = useState('');
  const [record, setRecord] = useState<TaskRunRecord | null>(null);
  const [visible, setVisible] = useState(300);

  useEffect(() => {
    if (runs.data === undefined) {
      return;
    }
    if (selectedId === null || !runs.data.some((run) => run.id === selectedId)) {
      setSelectedId(runs.data[0]?.id ?? null);
    }
  }, [runs.data, selectedId]);

  const runsRefetch = runs.refetch;
  const detailRefetch = detail.refetch;
  useEffect(() => {
    if (!live) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void runsRefetch();
      void detailRefetch();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [live, runsRefetch, detailRefetch]);

  const configurations = useMemo<{ key: string; label: string; entry?: ConfigurationReport }[]>(() => {
    const report = detail.data?.report;
    if (report !== null && report !== undefined) {
      return report.configurations.map((entry) => ({
        key: configKey(entry.configuration, entry.ablations),
        label: entry.ablations.length === 0 ? entry.configuration : `${entry.configuration} · ${entry.ablations.join('+')}`,
        entry,
      }));
    }
    const keys = new Map<string, { key: string; label: string; entry?: ConfigurationReport }>();
    for (const item of detail.data?.records ?? []) {
      const key = configKey(item.configuration, item.ablations);
      if (!keys.has(key)) {
        keys.set(key, {
          key,
          label: item.ablations.length === 0 ? item.configuration : `${item.configuration} · ${item.ablations.join('+')}`,
        });
      }
    }
    return [...keys.values()];
  }, [detail.data]);

  useEffect(() => {
    if (configurations.length === 0) {
      setConfig(null);
      return;
    }
    if (config === null || !configurations.some((entry) => entry.key === config)) {
      setConfig(configurations[0]?.key ?? null);
    }
  }, [configurations, config]);

  const selectedConfig = configurations.find((entry) => entry.key === config) ?? null;
  const records = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (detail.data?.records ?? []).filter((item) => {
      if (config !== null && configKey(item.configuration, item.ablations) !== config) {
        return false;
      }
      if (outcome !== 'all' && item.outcome !== outcome) {
        return false;
      }
      if (needle !== '' && !item.taskId.toLowerCase().includes(needle)) {
        return false;
      }
      return true;
    });
  }, [detail.data?.records, config, outcome, search]);

  useEffect(() => {
    setVisible(300);
  }, [config, outcome, search]);

  const stageData = selectedConfig?.entry?.stageWallClockMs;
  const stageBars =
    stageData === undefined
      ? []
      : Object.entries(stageData)
          .filter((entry): entry is [string, number] => entry[1] !== null)
          .map(([label, value]) => ({ label, value }));

  const configBars =
    detail.data?.report?.configurations.map((entry) => {
      const metric = entry.overall.metrics.find((item) => item.name === 'taskSuccess');
      return {
        label: entry.ablations.length === 0 ? entry.configuration : `${entry.configuration}+${entry.ablations.join('+')}`,
        value: (metric?.value ?? 0) * 100,
        tone: (metric?.value ?? 0) >= 0.8 ? ('ok' as const) : ('warn' as const),
      };
    }) ?? [];

  const failures =
    detail.data?.report?.failures.filter(
      (failure) => config === null || configKey(failure.configuration, failure.ablations) === config,
    ) ??
    (detail.data?.records ?? [])
      .filter((item) => !item.requirementSatisfied)
      .map((item) => ({
        taskId: item.taskId,
        configuration: item.configuration,
        ablations: item.ablations,
        repeat: item.repeat,
        reason: item.nullReason ?? item.acceptance.detail ?? 'no reason recorded',
      }));

  const startSelfTest = async (): Promise<void> => {
    try {
      await cli.start({ command: 'self-test' });
      void navigate('/console');
    } catch (error) {
      notify({
        title: 'Could not start the self-test',
        message: error instanceof Error ? error.message : String(error),
        tone: 'danger',
      });
    }
  };

  return (
    <Page
      eyebrow="Runs and evidence"
      title="Observability"
      description="Read result folders directly. Metrics are computed by the benchmark's own summarizer, not reimplemented here."
      actions={
        <>
          <Button
            icon={live ? 'stop' : 'play'}
            variant={live ? 'secondary' : 'primary'}
            aria-pressed={live}
            onClick={() => setLive((value) => !value)}
          >
            {live ? 'Pause live' : 'Go live'}
          </Button>
          <Button
            icon="refresh"
            onClick={() => {
              void runs.refetch();
              void detail.refetch();
            }}
          >
            Refresh
          </Button>
        </>
      }
    >
      {runs.isPending ? (
        <Skeleton lines={8} label="Scanning benchmark results" />
      ) : runs.isError ? (
        <ErrorState
          title="The results folder could not be read"
          message={runs.error instanceof Error ? runs.error.message : String(runs.error)}
          onRetry={() => {
            void runs.refetch();
          }}
        />
      ) : runs.data === undefined || runs.data.length === 0 ? (
        <Card>
          <EmptyState
            icon="activity"
            title="No benchmark results"
            body="Run configurations write results under benchmark/.out. The self-test checks the harness itself; a benchmark run produces the metrics this screen reads."
            actions={
              <>
                <Button icon="play" variant="primary" loading={cli.starting} onClick={() => void startSelfTest()}>
                  Run self-test
                </Button>
                <Button icon="terminal" onClick={() => void navigate('/console')}>
                  Open Console
                </Button>
              </>
            }
          />
        </Card>
      ) : (
        <>
          <div className="obs-toolbar">
            <span className="muted small">
              {String(runs.data.length)} result folder(s) · loaded {new Date(runs.dataUpdatedAt).toLocaleTimeString()}
              {live ? ' · live every 30s' : ' · paused'}
            </span>
            <div className="row">
              <Field label="Outcome">
                {(props) => (
                  <Select
                    {...props}
                    value={outcome}
                    onChange={(event) => setOutcome(event.target.value as typeof outcome)}
                  >
                    <option value="all">All outcomes</option>
                    <option value="succeeded">Succeeded</option>
                    <option value="failed">Failed</option>
                    <option value="unresolved">Unresolved</option>
                  </Select>
                )}
              </Field>
              <Field label="Search task">
                {(props) => (
                  <Input
                    {...props}
                    value={search}
                    placeholder="task id"
                    onChange={(event) => setSearch(event.target.value)}
                  />
                )}
              </Field>
            </div>
          </div>

          <div className="split obs-split">
            <Card className="panel-list obs-list">
              <div className="panel-head">
                <h2>Runs</h2>
                <Chip tone="neutral">{String(runs.data.length)}</Chip>
              </div>
              <div className="run-list">
                {runs.data.map((run) => (
                  <RunButton
                    key={run.id}
                    run={run}
                    active={run.id === selected?.id}
                    onClick={() => setSelectedId(run.id)}
                  />
                ))}
              </div>
            </Card>

            <div className="obs-detail">
              {selected === null ? (
                <Card>
                  <EmptyState icon="activity" title="Choose a run" body="Select a result folder on the left." />
                </Card>
              ) : selected.error !== null ? (
                <ErrorState
                  title="This result folder could not be read"
                  message={selected.error}
                  details={selected.resultsPath ?? selected.summaryPath ?? selected.relativePath}
                />
              ) : detail.isPending ? (
                <Skeleton lines={8} label="Loading the run" />
              ) : detail.isError ? (
                <ErrorState
                  title="The run detail could not be loaded"
                  message={detail.error instanceof Error ? detail.error.message : String(detail.error)}
                  onRetry={() => {
                    void detail.refetch();
                  }}
                />
              ) : detail.data === undefined ? (
                <ErrorState title="No run data" message="The result folder returned no data." />
              ) : (
                <>
                  <Card>
                    <div className="panel-head">
                      <div>
                        <h2 className="mono" title={selected.relativePath}>
                          {shortPath(selected.relativePath, 64)}
                        </h2>
                        <span className="muted small">
                          {fmtDate(detail.data.generatedAt)} · {detail.data.executor ?? 'unknown executor'}
                        </span>
                      </div>
                      <div className="row">
                        <Chip tone="info" icon="database">
                          {detail.data.split ?? 'unknown split'}
                        </Chip>
                        {detail.data.error !== null ? (
                          <Chip tone="warn" icon="alert">
                            {detail.data.error}
                          </Chip>
                        ) : null}
                      </div>
                    </div>
                    <div className="stat-grid obs-stats">
                      <Stat label="Task success" value={fmtPercent(detail.data.successRate)} tone={(detail.data.successRate ?? 0) >= 0.8 ? 'ok' : 'warn'} icon="check" />
                      <Stat label="Cost" value={fmtUsd(detail.data.costUsd)} icon="database" />
                      <Stat label="Tokens" value={fmtNumber(detail.data.tokens)} icon="code" />
                      <Stat label="Agent steps" value={fmtNumber(detail.data.agentSteps)} icon="activity" />
                      <Stat label="Tool errors" value={fmtNumber(detail.data.toolErrors)} tone={(detail.data.toolErrors ?? 0) > 0 ? 'warn' : 'ok'} icon="alert" />
                      <Stat label="Failures" value={fmtNumber(detail.data.failures)} tone={(detail.data.failures ?? 0) > 0 ? 'warn' : 'ok'} icon="alert" />
                    </div>
                    {detail.data.resultsPath !== null ? (
                      <p className="mono small path-line" title={detail.data.resultsPath}>
                        {shortPath(detail.data.resultsPath, 96)}
                      </p>
                    ) : null}
                  </Card>

                  {configurations.length > 0 ? (
                    <Section title="Configurations" description="Each configuration's own metrics, stages and findings.">
                      <Tabs
                        label="Configurations"
                        items={configurations.map((entry) => ({
                          id: entry.key,
                          label: entry.label,
                          ...(entry.entry === undefined ? {} : { count: entry.entry.runs }),
                        }))}
                        value={config ?? ''}
                        onChange={(id) => setConfig(id)}
                      />
                      {configBars.length > 0 ? (
                        <Bars
                          label="Task success by configuration"
                          data={configBars}
                          max={100}
                          format={(value) => `${value.toFixed(1)}%`}
                        />
                      ) : null}
                      {selectedConfig?.entry !== undefined ? (
                        <>
                          <div className="table-wrap" tabIndex={0}>
                            <table>
                              <caption className="visually-hidden">Metrics for {selectedConfig.label}</caption>
                              <thead>
                                <tr>
                                  <th scope="col">Metric</th>
                                  <th scope="col">Value</th>
                                  <th scope="col">Unit</th>
                                  <th scope="col">Note</th>
                                </tr>
                              </thead>
                              <tbody>
                                {selectedConfig.entry.overall.metrics.map((metric) => (
                                  <tr key={metric.name}>
                                    <td className="mono">{metric.name}</td>
                                    <td className="num">{fmtMetric(metric)}</td>
                                    <td>{metric.unit}</td>
                                    <td className="muted small">{metric.reason ?? ''}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {stageBars.length > 0 ? (
                            <div className="obs-stages">
                              <h3>Stage wall-clock</h3>
                              <Bars label="Stage wall-clock" data={stageBars} format={fmtMs} />
                            </div>
                          ) : null}
                          {selectedConfig.entry.findings.length > 0 ? (
                            <div className="run-findings">
                              {selectedConfig.entry.findings.map((finding) => (
                                <Chip key={finding} tone="warn" icon="alert">
                                  {finding}
                                </Chip>
                              ))}
                            </div>
                          ) : null}
                        </>
                      ) : null}
                    </Section>
                  ) : null}

                  <Section
                    title="Task records"
                    description={`${String(records.length)} of ${String(detail.data.records.length)} record(s) match the filters.`}
                  >
                    {detail.data.records.length === 0 ? (
                      <InlineNote tone="warn">
                        This run has a summary but no raw records. The summary metrics remain readable; the
                        per-task detail is unavailable.
                      </InlineNote>
                    ) : (
                      <>
                        <div className="table-wrap" tabIndex={0}>
                          <table>
                            <caption className="visually-hidden">Task records for the selected run</caption>
                            <thead>
                              <tr>
                                <th scope="col">Task</th>
                                <th scope="col">Config</th>
                                <th scope="col">Outcome</th>
                                <th scope="col">Acceptance</th>
                                <th scope="col">Cost</th>
                                <th scope="col">Tokens</th>
                                <th scope="col">Steps</th>
                                <th scope="col">Tool errors</th>
                                <th scope="col">Retries</th>
                                <th scope="col">Details</th>
                              </tr>
                            </thead>
                            <tbody>
                              {records.slice(0, visible).map((item, index) => (
                                <tr key={`${item.taskId}-${String(item.repeat)}-${String(index)}`}>
                                  <td className="mono">{item.taskId}</td>
                                  <td>{configKey(item.configuration, item.ablations)}</td>
                                  <td>
                                    <Chip tone={outcomeTone(item.outcome)}>{item.outcome}</Chip>
                                  </td>
                                  <td>
                                    <Chip
                                      tone={item.acceptance.passed ? 'ok' : item.acceptance.skipped ? 'warn' : 'danger'}
                                      icon={item.acceptance.passed ? 'check' : 'alert'}
                                    >
                                      {item.acceptance.passed ? 'passed' : item.acceptance.skipped ? 'skipped' : 'failed'}
                                    </Chip>
                                  </td>
                                  <td className="num">{fmtUsd(item.efficiency.costUsd)}</td>
                                  <td className="num">{fmtNumber(item.efficiency.tokensIn + item.efficiency.tokensOut)}</td>
                                  <td className="num">{fmtNumber(item.agent?.steps ?? null)}</td>
                                  <td className="num">{fmtNumber(item.agent?.toolErrors ?? null)}</td>
                                  <td className="num">{fmtNumber(item.retries)}</td>
                                  <td>
                                    <Button size="sm" variant="ghost" onClick={() => setRecord(item)}>
                                      Open
                                    </Button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div className="row space-between">
                          <p className="muted small">
                            Showing {String(Math.min(visible, records.length))} of {String(records.length)} matching
                            records.
                          </p>
                          {records.length > visible ? (
                            <Button size="sm" variant="ghost" icon="plus" onClick={() => setVisible((count) => count + 300)}>
                              Show 300 more
                            </Button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </Section>

                  <Section title="Failures" description="Runs whose acceptance did not pass, with the reason each run recorded.">
                    {failures.length === 0 ? (
                      <p className="muted">No failure was recorded for this configuration.</p>
                    ) : (
                      <ul className="failure-list">
                        {failures.slice(0, 100).map((failure, index) => (
                          <li key={`${failure.taskId}-${String(failure.repeat)}-${String(index)}`}>
                            <span className="mono">{failure.taskId}</span>
                            <span className="muted small">
                              {failure.configuration}
                              {failure.ablations.length === 0 ? '' : `+${failure.ablations.join('+')}`}
                            </span>
                            <span>{failure.reason}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </Section>
                </>
              )}
            </div>
          </div>
        </>
      )}

      <Dialog
        open={record !== null}
        title={record === null ? 'Run record' : record.taskId}
        description="The raw record the reporter wrote. Nothing here is recomputed."
        onClose={() => setRecord(null)}
        footer={
          <Button
            variant="ghost"
            icon="copy"
            onClick={() => {
              if (record !== null) {
                void navigator.clipboard.writeText(JSON.stringify(record, null, 2)).catch(() => undefined);
              }
            }}
          >
            Copy JSON
          </Button>
        }
      >
        <pre className="json">{record === null ? '' : JSON.stringify(record, null, 2)}</pre>
      </Dialog>
    </Page>
  );
}
