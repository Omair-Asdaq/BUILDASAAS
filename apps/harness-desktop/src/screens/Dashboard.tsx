import { useNavigate } from 'react-router-dom';
import type { ReactElement } from 'react';

import { Icon } from '../components/icons.js';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  InlineNote,
  Page,
  Section,
  Skeleton,
  Stat,
  useToast,
} from '../components/ui.js';
import { fmtDate, fmtNumber, fmtPercent, fmtUsd, shortPath } from '../format.js';
import {
  useCli,
  useHarness,
  useRepo,
  useRunDetail,
  useRuns,
  useSettings,
} from '../hooks.js';

function ago(value: number | null): string {
  if (value === null) {
    return 'not loaded';
  }
  const seconds = Math.max(0, Math.round((Date.now() - value) / 1000));
  if (seconds < 60) {
    return `${String(seconds)}s ago`;
  }
  return `${String(Math.floor(seconds / 60))}m ago`;
}

export function Dashboard(): ReactElement {
  const navigate = useNavigate();
  const settings = useSettings();
  const repo = useRepo();
  const harnessDir = settings.data?.harnessDir ?? null;
  const runs = useRuns(settings.data?.resultsDir);
  const latest = runs.data?.[0] ?? null;
  const detail = useRunDetail(latest);
  const harness = useHarness(harnessDir);
  const cli = useCli();
  const { notify } = useToast();

  if (repo.isError) {
    return (
      <Page title="Overview">
        <ErrorState
          title="The repository could not be read"
          message={repo.error instanceof Error ? repo.error.message : String(repo.error)}
          onRetry={() => {
            void repo.refetch();
          }}
        />
      </Page>
    );
  }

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
      eyebrow="Local workspace"
      title="Overview"
      description="What is ready, what ran last, and where to go next."
      actions={
        <>
          <Button
            icon="play"
            variant="primary"
            loading={cli.starting}
            disabled={cli.active !== null}
            onClick={() => void startSelfTest()}
          >
            Run self-test
          </Button>
          <Button
            icon="refresh"
            onClick={() => {
              void runs.refetch();
              void harness.refetch();
              void repo.refetch();
            }}
          >
            Refresh
          </Button>
        </>
      }
    >
      <div className="health-grid">
        <Card className="health-card">
          <div className="health-icon">
            <Icon name="grid" size={18} />
          </div>
          <div>
            <div className="health-label">Repository</div>
            <strong>{repo.data?.name ?? 'Checking…'}</strong>
            <div className="muted small">
              {repo.data === undefined
                ? 'Reading the checkout'
                : `${repo.data.branch ?? 'no branch'} · ${repo.data.commit ?? 'no commit'}`}
            </div>
          </div>
          <Chip tone={repo.data?.dirty === true ? 'warn' : 'ok'} icon={repo.data?.dirty === true ? 'alert' : 'check'}>
            {repo.data?.dirty === true ? 'dirty tree' : 'clean tree'}
          </Chip>
        </Card>

        <Card className="health-card">
          <div className="health-icon">
            <Icon name="layers" size={18} />
          </div>
          <div>
            <div className="health-label">Harness</div>
            <strong>
              {settings.data?.harnessDir === null || settings.data?.harnessDir === undefined
                ? 'Not selected'
                : harness.data?.validation.ok === true
                  ? 'Valid'
                  : harness.isError
                    ? 'Unreadable'
                    : harness.isPending
                      ? 'Checking…'
                      : `${String(harness.data?.validation.problems.length ?? 0)} problem(s)`}
            </strong>
            <div className="muted small" title={harnessDir === null ? '' : harnessDir}>
              {harnessDir === null ? 'Choose a harness folder' : shortPath(harnessDir, 46)}
            </div>
          </div>
          <Chip
            tone={
              settings.data?.harnessDir === null || settings.data?.harnessDir === undefined
                ? 'neutral'
                : harness.data?.validation.ok === true
                  ? 'ok'
                  : 'warn'
            }
            icon={harness.data?.validation.ok === true ? 'check' : 'info'}
          >
            {settings.data?.harnessDir === null || settings.data?.harnessDir === undefined
              ? 'not set'
              : harness.data?.validation.ok === true
                ? 'valid'
                : 'review'}
          </Chip>
        </Card>

        <Card className="health-card">
          <div className="health-icon">
            <Icon name="terminal" size={18} />
          </div>
          <div>
            <div className="health-label">Benchmark CLI</div>
            <strong>{repo.data?.benchmarkCli === true ? 'Ready' : 'Not built'}</strong>
            <div className="muted small">
              {repo.data?.benchmarkCli === true
                ? 'benchmark/dist/cli.js is present'
                : 'Build it to run commands'}
            </div>
          </div>
          <Chip tone={repo.data?.benchmarkCli === true ? 'ok' : 'warn'} icon={repo.data?.benchmarkCli === true ? 'check' : 'alert'}>
            {repo.data?.benchmarkCli === true ? 'ready' : 'missing'}
          </Chip>
        </Card>

        <Card className="health-card">
          <div className="health-icon">
            <Icon name="activity" size={18} />
          </div>
          <div>
            <div className="health-label">Results</div>
            <strong>{runs.data === undefined ? 'Checking…' : `${String(runs.data.length)} run(s)`}</strong>
            <div className="muted small">{latest === null ? 'No results yet' : latest.relativePath}</div>
          </div>
          <Chip tone={latest === null ? 'neutral' : 'info'} icon="database">
            {latest === null ? 'empty' : 'loaded'}
          </Chip>
        </Card>
      </div>

      {repo.data?.benchmarkCli === false ? (
        <InlineNote tone="warn">
          The benchmark CLI is missing. <strong>Build benchmark</strong> in the Console, or run{' '}
          <code>pnpm --filter @buildasaas/benchmark build</code> once.
        </InlineNote>
      ) : null}

      <div className="quick-grid">
        <Button icon="layers" onClick={() => void navigate('/harness')}>
          Open harness
        </Button>
        <Button icon="wand" onClick={() => void navigate('/compose')}>
          Compose edits
        </Button>
        <Button icon="book" onClick={() => void navigate('/library')}>
          Experience library
        </Button>
        <Button icon="activity" onClick={() => void navigate('/observability')}>
          Observability
        </Button>
      </div>

      <Section
        title="Latest run"
        description={
          latest === null
            ? 'Results appear here after a benchmark run.'
            : `${latest.relativePath} · ${fmtDate(latest.generatedAt)} · ${ago(runs.dataUpdatedAt)}`
        }
        actions={
          <Button size="sm" variant="ghost" onClick={() => void navigate('/observability')}>
            View all runs
          </Button>
        }
      >
        {runs.isPending ? (
          <Skeleton lines={3} label="Loading runs" />
        ) : runs.isError ? (
          <ErrorState
            message={runs.error instanceof Error ? runs.error.message : String(runs.error)}
            onRetry={() => {
              void runs.refetch();
            }}
          />
        ) : latest === null ? (
          <EmptyState
            icon="activity"
            title="No benchmark results yet"
            body="Run the harness self-test to check the harness itself, or run a benchmark configuration to produce results."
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
        ) : detail.isPending ? (
          <Skeleton lines={4} label="Loading the latest run" />
        ) : detail.isError ? (
          <ErrorState
            message={detail.error instanceof Error ? detail.error.message : String(detail.error)}
            onRetry={() => {
              void detail.refetch();
            }}
          />
        ) : (
          <>
            <div className="stat-grid">
              <Stat
                label="Task success"
                value={fmtPercent(detail.data?.successRate)}
                note={`${String(detail.data?.runCount ?? 0)} run(s)`}
                tone={(detail.data?.successRate ?? 0) >= 0.8 ? 'ok' : 'warn'}
                icon="check"
              />
              <Stat label="Cost" value={fmtUsd(detail.data?.costUsd)} note="measured, not modelled" icon="database" />
              <Stat label="Tokens" value={fmtNumber(detail.data?.tokens)} note="input + output" icon="code" />
              <Stat label="Agent steps" value={fmtNumber(detail.data?.agentSteps)} note="recorded when available" icon="activity" />
              <Stat
                label="Failures"
                value={fmtNumber(detail.data?.failures)}
                note="runs whose acceptance did not pass"
                tone={(detail.data?.failures ?? 0) > 0 ? 'warn' : 'ok'}
                icon="alert"
              />
            </div>
            {detail.data?.report != null ? (
              <div className="run-findings">
                {detail.data.report.findings.slice(0, 3).map((finding) => (
                  <Chip key={finding} tone="warn" icon="alert">
                    {finding}
                  </Chip>
                ))}
              </div>
            ) : null}
          </>
        )}
      </Section>

      <Section title="Recent runs" description="The newest five result folders under benchmark/.out.">
        {runs.data === undefined || runs.data.length === 0 ? (
          <p className="muted">No runs to list yet.</p>
        ) : (
          <div className="table-wrap" tabIndex={0}>
            <table>
              <caption className="visually-hidden">Recent benchmark runs</caption>
              <thead>
                <tr>
                  <th scope="col">Run</th>
                  <th scope="col">Generated</th>
                  <th scope="col">Success</th>
                  <th scope="col">Runs</th>
                  <th scope="col">Failures</th>
                  <th scope="col">Cost</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.slice(0, 5).map((run) => (
                  <tr key={run.id}>
                    <td>
                      <span className="mono">{run.relativePath}</span>
                      {run.error !== null ? (
                        <Chip tone="danger" icon="alert">
                          unreadable
                        </Chip>
                      ) : null}
                    </td>
                    <td>{fmtDate(run.generatedAt)}</td>
                    <td className="num">{fmtPercent(run.successRate)}</td>
                    <td className="num">{fmtNumber(run.runCount)}</td>
                    <td className="num">{fmtNumber(run.failures)}</td>
                    <td className="num">{fmtUsd(run.costUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </Page>
  );
}
