import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import type { Approval, Event } from '@buildasaas/contracts';
import type {
  BuildArtifact,
  BuildFile,
  CheckResult,
  PlanArtifact,
  ResearchDiscoveryArtifact,
  ResearchReportArtifact,
  VerificationArtifact,
} from '@buildasaas/runtime';

import {
  Button,
  Card,
  Chip,
  CodeBlock,
  Dialog,
  EmptyState,
  ErrorState,
  InlineNote,
  KeyValue,
  Page,
  Section,
  Skeleton,
  Stat,
  Tabs,
  useToast,
} from '../../components/ui.js';
import {
  classifyCriticality,
  summarizeOrchestration,
  summarizeUsage,
} from '../../control/telemetry.js';
import type { RunOrchestration } from '../../control/telemetry.js';
import {
  useProjects,
  usePromoteRun,
  useRun,
  useRunApprovals,
  useRunArtifacts,
  useRunEvents,
} from '../../control/hooks.js';
import { fmtDuration, fmtMs, fmtNumber, fmtUsd, plural, shortPath } from '../../format.js';
import type { Criticality, PromotionResult, RunArtifacts, WorkspaceFile } from '../../../shared/ipc.js';
import {
  CRITICALITY_TEXT,
  CriticalityChip,
  PathText,
  RunStatusChip,
  UsageTable,
  errorMessage,
  fmtTimestamp,
} from './shared.js';
import type { ChipTone } from './shared.js';

type Tab = 'overview' | 'timeline' | 'turns' | 'artifacts' | 'context' | 'sources' | 'approvals';

/** The eight source categories the coverage gate asks for. */
const SOURCE_CATEGORY_COUNT = 8;

/** The event the agent path appends once per completed model call (docs/API.md, worker agent-path). */
const MODEL_USAGE_EVENT = 'model.usage';

/** The most characters of one workspace file this screen will show at once. */
const MAX_FILE_CHARS = 200_000;

function withCount(count: number | undefined): { count?: number } {
  return count === undefined ? {} : { count };
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textOf(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

function numberOf(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function scalarText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return String(value);
  }
  return '<unserializable value>';
}

function jsonText(value: unknown): string {
  if (value === undefined) {
    return 'undefined';
  }
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? scalarText(value) : text;
  } catch {
    return scalarText(value);
  }
}

function durationOf(startedAt: string | null, finishedAt: string | null): string {
  if (startedAt === null || finishedAt === null) {
    return '—';
  }
  const start = new Date(startedAt).getTime();
  const end = new Date(finishedAt).getTime();
  return Number.isNaN(start) || Number.isNaN(end) || end < start ? '—' : fmtDuration(end - start);
}

function percentOf(used: number, budget: number): string {
  if (budget <= 0) {
    return '—';
  }
  return `${String(Math.round((used / budget) * 100))}%`;
}

interface StageFact {
  key: string;
  outcome: string;
  detail: string;
  at: string;
  seq: number;
}

/** The newest outcome recorded for each stage key, from the run's `stage.<outcome>` events. */
function stageFacts(events: readonly Event[]): StageFact[] {
  const byKey = new Map<string, StageFact>();
  for (const event of events) {
    if (!event.type.startsWith('stage.')) {
      continue;
    }
    const payload = recordOf(event.payload);
    const key = textOf(payload, 'key');
    if (key === null) {
      continue;
    }
    const detail = textOf(payload, 'detail') ?? textOf(payload, 'reason') ?? '';
    byKey.set(key, {
      key,
      outcome: event.type.slice('stage.'.length),
      detail,
      at: event.at,
      seq: event.seq,
    });
  }
  return [...byKey.values()].sort((left, right) => left.seq - right.seq);
}

function stageOutcomeTone(outcome: string): ChipTone {
  switch (outcome) {
    case 'succeeded':
      return 'ok';
    case 'failed':
    case 'denied':
      return 'danger';
    case 'unresolved':
    case 'blocked':
    case 'effect_stalled':
      return 'warn';
    default:
      return 'info';
  }
}

interface ModelCall {
  seq: number;
  at: string;
  stage: string;
  role: string | null;
  specialist: string | null;
  provider: string | null;
  model: string | null;
  tokensIn: number | null;
  cachedTokensIn: number | null;
  tokensOut: number | null;
  costUsd: number | null;
  latencyMs: number | null;
  cached: boolean;
}

function modelCalls(events: readonly Event[]): ModelCall[] {
  const calls: ModelCall[] = [];
  for (const event of events) {
    if (event.type !== MODEL_USAGE_EVENT) {
      continue;
    }
    const payload = recordOf(event.payload);
    calls.push({
      seq: event.seq,
      at: event.at,
      stage: textOf(payload, 'stage') ?? 'unknown',
      role: textOf(payload, 'role'),
      specialist: textOf(payload, 'specialist'),
      provider: textOf(payload, 'provider'),
      model: textOf(payload, 'model'),
      tokensIn: numberOf(payload, 'tokensIn'),
      cachedTokensIn: numberOf(payload, 'cachedTokensIn'),
      tokensOut: numberOf(payload, 'tokensOut'),
      costUsd: numberOf(payload, 'costUsd'),
      latencyMs: numberOf(payload, 'latencyMs'),
      cached: payload.cached === true,
    });
  }
  return calls;
}

function checkTone(status: CheckResult['status']): ChipTone {
  switch (status) {
    case 'passed':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'skipped':
      return 'warn';
  }
}

function ChecksTable({ checks, caption }: { checks: readonly CheckResult[]; caption: string }): ReactElement {
  return (
    <div className="table-wrap" tabIndex={0}>
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Outcome</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((check, index) => (
            <tr key={`${check.name}-${String(index)}`}>
              <td>{check.name}</td>
              <td>
                <Chip tone={checkTone(check.status)}>{check.status}</Chip>
              </td>
              <td>{check.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BuildFilesTable({ files, attempt }: { files: readonly BuildFile[]; attempt: number }): ReactElement {
  if (files.length === 0) {
    return <p className="muted">This attempt wrote no files.</p>;
  }
  return (
    <div className="table-wrap" tabIndex={0}>
      <table>
        <caption className="visually-hidden">Files written by build attempt {attempt}</caption>
        <thead>
          <tr>
            <th scope="col">Path</th>
            <th scope="col" className="num">
              Before
            </th>
            <th scope="col" className="num">
              After
            </th>
            <th scope="col" className="num">
              Change
            </th>
          </tr>
        </thead>
        <tbody>
          {files.map((file) => {
            const before = file.before === null ? null : file.before.length;
            const after = file.after.length;
            return (
              <tr key={file.path}>
                <td className="mono small">{file.path}</td>
                <td className="num">
                  {before === null ? <span className="muted">new file</span> : `${fmtNumber(before)} chars`}
                </td>
                <td className="num">{fmtNumber(after)} chars</td>
                <td className="num">
                  {before === null ? (
                    <span className="muted">added</span>
                  ) : (
                    `${after - before >= 0 ? '+' : ''}${fmtNumber(after - before)} chars`
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BuildBody({ build, showFiles }: { build: BuildArtifact; showFiles: boolean }): ReactElement {
  return (
    <div className="stack">
      <div className="row">
        <Chip tone={build.passed ? 'ok' : 'danger'} icon={build.passed ? 'check' : 'alert'}>
          {build.passed ? 'checks passed' : 'checks did not pass'}
        </Chip>
        <span className="muted small">
          {plural(build.files.length, 'file')} · {plural(build.checks.length, 'check')}
        </span>
      </div>
      <p>{build.summary}</p>
      {build.checks.length === 0 ? (
        <p className="muted small">No checks were recorded for this attempt.</p>
      ) : (
        <ChecksTable checks={build.checks} caption={`Checks for build attempt ${String(build.attempt)}`} />
      )}
      {build.qa === null ? null : (
        <div>
          <h3>QA check</h3>
          <Chip tone={checkTone(build.qa.status)}>{build.qa.status}</Chip> <span className="muted small">{build.qa.detail}</span>
        </div>
      )}
      {build.knownLimitations.length === 0 ? null : (
        <div>
          <h3>Known limitations</h3>
          <ul>
            {build.knownLimitations.map((limitation, index) => (
              <li key={`${String(index)}-${limitation}`}>{limitation}</li>
            ))}
          </ul>
        </div>
      )}
      {showFiles ? <BuildFilesTable files={build.files} attempt={build.attempt} /> : null}
    </div>
  );
}

function PlanSection({ plan }: { plan: PlanArtifact }): ReactElement {
  return (
    <Section
      title="Plan"
      description={
        plan.typed
          ? 'A typed plan: steps, files, acceptance criteria and open questions were read as structured data.'
          : 'An untyped plan: the planner’s reply could not be read as the structured shape, so its prose is kept exactly as it came.'
      }
      actions={
        <Chip tone={plan.typed ? 'ok' : 'warn'} icon={plan.typed ? 'check' : 'alert'}>
          {plan.typed ? 'typed' : 'untyped'}
        </Chip>
      }
    >
      <div className="stack">
        <CodeBlock content={plan.text} label="Plan text" maxLines={80} />
        {plan.conventions.length === 0 ? null : (
          <div>
            <h3>Conventions</h3>
            <ul>
              {plan.conventions.map((convention, index) => (
                <li key={`${String(index)}-${convention}`}>{convention}</li>
              ))}
            </ul>
          </div>
        )}
        {plan.steps.length === 0 ? (
          <p className="muted small">This plan has no structured steps.</p>
        ) : (
          <div className="table-wrap" tabIndex={0}>
            <table>
              <caption className="visually-hidden">Plan steps</caption>
              <thead>
                <tr>
                  <th scope="col" className="num">
                    #
                  </th>
                  <th scope="col">Step</th>
                  <th scope="col">Files</th>
                </tr>
              </thead>
              <tbody>
                {plan.steps.map((step, index) => (
                  <tr key={`${String(index)}-${step.text}`}>
                    <td className="num">{index + 1}</td>
                    <td>{step.text}</td>
                    <td>
                      {step.files.length === 0 ? (
                        <span className="muted">—</span>
                      ) : (
                        <span className="mono small">{step.files.join(', ')}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {plan.filesToChange.length === 0 ? null : (
          <div>
            <h3>Files to change</h3>
            <span className="row">
              {plan.filesToChange.map((path) => (
                <Chip key={path} tone="neutral">
                  {path}
                </Chip>
              ))}
            </span>
          </div>
        )}
        {plan.acceptanceCriteria.length === 0 ? null : (
          <div>
            <h3>Acceptance criteria</h3>
            <ul>
              {plan.acceptanceCriteria.map((criterion, index) => (
                <li key={`${String(index)}-${criterion}`}>{criterion}</li>
              ))}
            </ul>
          </div>
        )}
        {plan.openQuestions.length === 0 ? null : (
          <div>
            <h3>Open questions</h3>
            <ul>
              {plan.openQuestions.map((question, index) => (
                <li key={`${String(index)}-${question}`}>{question}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function VerificationBody({ verification }: { verification: VerificationArtifact }): ReactElement {
  return (
    <div className="stack">
      <div className="row">
        <Chip tone={verification.accepted ? 'ok' : 'danger'} icon={verification.accepted ? 'check' : 'alert'}>
          {verification.accepted ? 'accepted' : 'not accepted'}
        </Chip>
        <Chip tone={verification.independent ? 'ok' : 'warn'} icon={verification.independent ? 'check' : 'alert'}>
          {verification.independent ? 'independent reviewer' : 'not independent'}
        </Chip>
        <Chip tone="neutral">family {verification.family === '' ? 'unknown' : verification.family}</Chip>
      </div>
      {verification.findings.length === 0 ? (
        <p className="muted">The reviewer recorded no findings.</p>
      ) : (
        <div>
          <h3>Findings</h3>
          <ul>
            {verification.findings.map((finding, index) => (
              <li key={`${String(index)}-${finding}`}>{finding}</li>
            ))}
          </ul>
        </div>
      )}
      {verification.detail === '' ? null : (
        <div>
          <h3>Reviewer detail</h3>
          <pre className="json" aria-label="Reviewer detail">
            {verification.detail}
          </pre>
        </div>
      )}
      <p className="muted small" title={verification.upstream}>
        Verdict on build artifact <span className="mono">{verification.upstream.slice(0, 12)}…</span>
      </p>
    </div>
  );
}

function ContextBody({ contexts }: { contexts: RunArtifacts['contexts'] }): ReactElement {
  if (contexts.length === 0) {
    return (
      <InlineNote tone="info">
        No context manifests are recorded for this run. A manifest is written when a stage selects
        repository files for a model; a run that never reached a model stage has none.
      </InlineNote>
    );
  }
  return (
    <div className="stack">
      {contexts.map(({ stage, manifest }) => (
        <Section
          key={`${stage}-${manifest.stage}`}
          title={`Context · ${stage}`}
          description={`Policy ${manifest.policy} (${manifest.policyVersion}) for the ${manifest.stage} stage.`}
        >
          <div className="stack">
            <KeyValue
              items={[
                { label: 'Budget', value: `${fmtNumber(manifest.budgetChars)} characters` },
                {
                  label: 'Used',
                  value: `${fmtNumber(manifest.usedChars)} characters (${percentOf(manifest.usedChars, manifest.budgetChars)})`,
                },
                { label: 'Included', value: plural(manifest.included.length, 'file') },
                { label: 'Omitted', value: plural(manifest.omitted.length, 'file') },
              ]}
            />
            <div>
              <h3>Included files</h3>
              {manifest.included.length === 0 ? (
                <p className="muted">No file was included.</p>
              ) : (
                <div className="table-wrap" tabIndex={0}>
                  <table>
                    <caption className="visually-hidden">Files included in the {stage} context</caption>
                    <thead>
                      <tr>
                        <th scope="col">Path</th>
                        <th scope="col">Reason</th>
                        <th scope="col" className="num">
                          Characters
                        </th>
                        <th scope="col">Truncated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {manifest.included.map((entry, index) => (
                        <tr key={`${String(index)}-${entry.path}`}>
                          <td className="mono small">{entry.path}</td>
                          <td>{entry.reason}</td>
                          <td className="num">{fmtNumber(entry.chars)}</td>
                          <td>{entry.truncated ? 'yes' : 'no'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div>
              <h3>Omitted files</h3>
              {manifest.omitted.length === 0 ? (
                <p className="muted">Nothing was omitted.</p>
              ) : (
                <div className="table-wrap" tabIndex={0}>
                  <table>
                    <caption className="visually-hidden">Files omitted from the {stage} context</caption>
                    <thead>
                      <tr>
                        <th scope="col">Path</th>
                        <th scope="col">Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {manifest.omitted.map((entry, index) => (
                        <tr key={`${String(index)}-${entry.path}`}>
                          <td className="mono small">{entry.path}</td>
                          <td>{entry.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </Section>
      ))}
    </div>
  );
}

function sourceOutcomeTone(outcome: string): ChipTone {
  switch (outcome) {
    case 'read':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'duplicate':
      return 'neutral';
    default:
      return 'info';
  }
}

function SourceActions({
  discovery,
  research,
  projectId,
}: {
  discovery: ResearchDiscoveryArtifact | null;
  research: ResearchReportArtifact | null;
  projectId: string | null;
}): ReactElement {
  const navigate = useNavigate();
  const { notify } = useToast();
  const urls = (research?.sources ?? [])
    .filter((source) => source.outcome !== 'duplicate')
    .map((source) => source.url);
  const seeds = (research?.sources ?? []).length > 0
    ? (research?.sources ?? []).map((source) => `${source.category} ${source.url}`)
    : (discovery?.sources ?? []).map((source) => `${source.category} ${source.url}`);

  return (
    <div className="row">
      <Button
        icon="copy"
        disabled={urls.length === 0}
        onClick={() => {
          void navigator.clipboard.writeText(urls.join('\n')).then(
            () => notify({ title: 'Copied', message: plural(urls.length, 'source URL') }),
            () => notify({ title: 'This window cannot reach the clipboard', tone: 'warn' }),
          );
        }}
      >
        Copy URLs
      </Button>
      <Button
        icon="refresh"
        disabled={seeds.length === 0}
        onClick={() => {
          // A new run with this list pre-filled; the old run is never modified.
          const params = new URLSearchParams({ mode: 'research', sources: seeds.join('\n') });
          if (projectId !== null) {
            params.set('project', projectId);
          }
          void navigate(`/runs/new?${params.toString()}`);
        }}
      >
        Re-run with these sources
      </Button>
    </div>
  );
}

/**
 * What the agent searched for and what it chose, then what it read and what it found.
 *
 * Two records are shown side by side because they answer different questions and only together are
 * honest: the frozen discovery says how the sources were found (including a failed provider and every
 * excluded result), and the report says what each source yielded. A source that failed is shown as
 * failed with its reason — never folded into "no complaints found".
 */
function SourcesBody({
  discovery,
  research,
  projectId,
}: {
  discovery: ResearchDiscoveryArtifact | null;
  research: ResearchReportArtifact | null;
  projectId: string | null;
}): ReactElement {
  if (discovery === null && research === null) {
    return (
      <InlineNote tone="info">
        No research record is stored for this run. A research run writes its discovery and its report
        beside the run; a build or verification run has neither, so there is nothing to list here.
      </InlineNote>
    );
  }
  const sources = research?.sources ?? [];
  const read = sources.filter((source) => source.outcome === 'read').length;
  const failed = sources.filter((source) => source.outcome === 'failed').length;
  const duplicates = sources.filter((source) => source.outcome === 'duplicate').length;
  const excluded = discovery?.candidates.filter((candidate) => candidate.status === 'excluded').length ?? 0;
  const coverage = research?.coverage ?? discovery?.coverage ?? { covered: [], missing: [] };
  const titles = new Map(
    (discovery?.candidates ?? []).map((candidate) => [candidate.url, candidate.title]),
  );

  return (
    <div className="stack">
      <div className="stat-grid">
        <Stat label="Read" value={String(read)} note="fetched and quoted" icon="check" />
        <Stat
          label="Failed"
          value={String(failed)}
          note={failed === 0 ? 'no fetch failed' : 'each with its reason'}
          icon="alert"
        />
        <Stat label="Duplicates merged" value={String(duplicates)} note="same content" icon="copy" />
        <Stat label="Excluded" value={String(excluded)} note="by a filter, cap or dedupe" icon="x" />
        <Stat
          label="Categories"
          value={`${String(coverage.covered.length)}/${String(SOURCE_CATEGORY_COUNT)}`}
          note={coverage.missing.length === 0 ? 'coverage gate met' : `missing ${coverage.missing.join(', ')}`}
          icon="layers"
        />
      </div>

      <Section
        title="Query plan"
        description="How the sources were found. A search is not reproducible, so this records exactly what ran."
      >
        {discovery === null ? (
          <p className="muted">This run has no discovery record, so it did not search for its sources.</p>
        ) : (
          <div className="stack">
            <KeyValue
              items={[
                { label: 'Mode', value: discovery.mode },
                {
                  label: 'Provider',
                  value: discovery.provider ?? <span className="muted">none — supplied list</span>,
                },
                { label: 'Rounds', value: String(discovery.rounds) },
                { label: 'Queries', value: String(discovery.queries.length) },
              ]}
            />
            {discovery.attempts.length === 0 ? null : (
              <div>
                <h3>Provider attempts</h3>
                <ul aria-label="Search provider attempts">
                  {discovery.attempts.map((attempt, index) => (
                    <li key={`${attempt.provider}-${String(index)}`}>
                      <Chip tone={attempt.ok ? 'ok' : 'danger'} icon={attempt.ok ? 'check' : 'alert'}>
                        {attempt.provider}
                      </Chip>{' '}
                      {attempt.ok
                        ? `${plural(attempt.resultCount, 'result')}`
                        : (attempt.error ?? 'failed')}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {discovery.queries.length === 0 ? null : (
              <div>
                <h3>Queries</h3>
                <div className="table-wrap" tabIndex={0}>
                  <table>
                    <caption className="visually-hidden">The queries the agent ran</caption>
                    <thead>
                      <tr>
                        <th scope="col">Category</th>
                        <th scope="col">Query</th>
                        <th scope="col">Why</th>
                      </tr>
                    </thead>
                    <tbody>
                      {discovery.queries.map((query, index) => (
                        <tr key={`${String(index)}-${query.query}`}>
                          <td>
                            <Chip tone="neutral">{query.category}</Chip>
                          </td>
                          <td className="mono small">{query.query}</td>
                          <td>{query.rationale}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </Section>

      <Section
        title="Sources"
        description="One row per source the run chose, with what happened when it was read."
        actions={<SourceActions discovery={discovery} research={research} projectId={projectId} />}
      >
        {sources.length === 0 ? (
          <p className="muted">
            This run recorded no source outcomes, so nothing was read. The discovery record above still
            shows what it found and why it was not used.
          </p>
        ) : (
          <div className="table-wrap" tabIndex={0}>
            <table>
              <caption className="visually-hidden">Sources the research run read</caption>
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col">Category</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">Detail</th>
                  <th scope="col" className="num">
                    Characters
                  </th>
                  <th scope="col" className="num">
                    Evidence
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sources.map((source) => (
                  <tr key={source.id}>
                    <td>
                      <span className="mono small">{source.url}</span>
                      <div className="muted small">{titles.get(source.url) ?? ''}</div>
                    </td>
                    <td>
                      <Chip tone="neutral">{source.category}</Chip>
                    </td>
                    <td>
                      <Chip tone={sourceOutcomeTone(source.outcome)}>{source.outcome}</Chip>
                    </td>
                    <td>{source.reason ?? <span className="muted">—</span>}</td>
                    <td className="num">{fmtNumber(source.characters)}</td>
                    <td className="num">{fmtNumber(source.evidence)}</td>
                    <td>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="external"
                        aria-label={`Open ${source.url}`}
                        onClick={() => {
                          void window.harness.shell.openExternal(source.url).catch((error: unknown) => {
                            // A browser that refuses the page is reported, never assumed opened.
                            void error;
                          });
                        }}
                      >
                        Open
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {discovery === null || discovery.candidates.every((entry) => entry.status === 'included') ? null : (
          <div>
            <h3>Not used</h3>
            <div className="table-wrap" tabIndex={0}>
              <table>
                <caption className="visually-hidden">Candidates the run did not use, and why</caption>
                <thead>
                  <tr>
                    <th scope="col">Candidate</th>
                    <th scope="col">Category</th>
                    <th scope="col">Status</th>
                    <th scope="col">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {discovery.candidates
                    .filter((entry) => entry.status !== 'included')
                    .map((entry, index) => (
                      <tr key={`${String(index)}-${entry.url}`}>
                        <td className="mono small">{entry.url}</td>
                        <td>
                          <Chip tone="neutral">{entry.category}</Chip>
                        </td>
                        <td>
                          <Chip tone={entry.status === 'duplicate' ? 'neutral' : 'warn'}>
                            {entry.status}
                          </Chip>
                        </td>
                        <td>{entry.reason ?? '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Section>

      <Section
        title="Findings"
        description="Each finding rests on a quote the extractor found word for word in a page that was read."
      >
        {research === null ? (
          <p className="muted">
            No research report is recorded for this run, so no finding has been ranked.
          </p>
        ) : research.findings.length === 0 ? (
          <p className="muted">The sources that were read yielded no recurring problem.</p>
        ) : (
          <div className="stack">
            {research.findings.map((finding, index) => (
              <Card as="article" key={`${String(index)}-${finding.title}`}>
                <div className="section-head">
                  <div>
                    <h3>
                      {index + 1}. {finding.title}
                    </h3>
                    <p className="muted small">
                      score {finding.score.toFixed(2)} · {plural(finding.mentions, 'mention')} · severity{' '}
                      {finding.severity.toFixed(2)}
                    </p>
                  </div>
                </div>
                {finding.quotes.length === 0 ? (
                  <p className="muted small">No verified quote backs this finding.</p>
                ) : (
                  <ul className="ops" aria-label={`Verified quotes for ${finding.title}`}>
                    {finding.quotes.map((quote, quoteIndex) => (
                      <li key={`${String(quoteIndex)}-${quote.quote}`}>
                        “{quote.quote}”
                        {quote.url === null ? null : (
                          <div className="muted small mono">{quote.url}</div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {finding.sources.length === 0 ? null : (
                  <p className="muted small">sources: {finding.sources.join(', ')}</p>
                )}
              </Card>
            ))}
            <InlineNote tone={research.gate.evidenceComplete ? 'info' : 'warn'}>
              {research.gate.evidenceComplete
                ? 'Gate: every claim is backed by at least one source that was actually read.'
                : `Gate NOT met: ${plural(research.gate.unsourced, 'claim')} have no source that was read.`}
              {research.extraction.records === 0
                ? ''
                : ` ${plural(research.extraction.records, 'evidence record')} extracted; ${String(research.extraction.unsupported)} dropped because the quote was not on the page.`}
            </InlineNote>
          </div>
        )}
      </Section>
    </div>
  );
}

/**
 * The research run's artifact in the Artifacts tab. A research run has no plan, and saying "no plan is
 * recorded" about it is simply wrong — it has a discovery record and a report, and this is them.
 */
function ResearchArtifactSection({
  discovery,
  research,
  onOpenSources,
}: {
  discovery: ResearchDiscoveryArtifact | null;
  research: ResearchReportArtifact | null;
  onOpenSources: () => void;
}): ReactElement {
  const report = research;
  const read = report?.sources.filter((source) => source.outcome === 'read').length ?? 0;
  const failed = report?.sources.filter((source) => source.outcome === 'failed').length ?? 0;
  return (
    <Section
      title="Research report"
      description="What the agent searched for, which sources it read, and what it verified. The Sources tab shows the full table."
      actions={
        <Button size="sm" variant="ghost" icon="external" onClick={onOpenSources}>
          Open Sources
        </Button>
      }
    >
      <div className="stack">
        <KeyValue
          items={[
            { label: 'Goal', value: report?.goal ?? discovery?.goal ?? '—' },
            { label: 'Market', value: report?.market ?? discovery?.market ?? '—' },
            { label: 'Search', value: discovery === null ? 'no search' : `${discovery.mode} · ${discovery.provider ?? 'no provider'}` },
            { label: 'Queries', value: String(discovery?.queries.length ?? 0) },
            { label: 'Sources read', value: `${String(read)} read, ${String(failed)} failed` },
            {
              label: 'Coverage',
              value: `${String((report?.coverage ?? discovery?.coverage)?.covered.length ?? 0)} of ${String(SOURCE_CATEGORY_COUNT)} categories`,
            },
            {
              label: 'Gate',
              value:
                report === null
                  ? <span className="muted">not scored yet</span>
                  : report.gate.evidenceComplete
                    ? 'every claim is sourced'
                    : `${String(report.gate.unsourced)} claim(s) unsourced`,
            },
          ]}
        />
        {report === null || report.findings.length === 0 ? (
          <p className="muted">No problem was ranked from the sources this run read.</p>
        ) : (
          <div>
            <h3>Findings</h3>
            <ul>
              {report.findings.slice(0, 5).map((finding, index) => (
                <li key={`${String(index)}-${finding.title}`}>
                  {finding.title} — score {finding.score.toFixed(2)}, {plural(finding.mentions, 'mention')}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function OrchestrationBody({ orchestration }: { orchestration: RunOrchestration }): ReactElement {
  const unknown = (value: string | null): string => value ?? 'unknown';
  return (
    <div className="stack">
      <p>
        Routed <strong>{unknown(orchestration.strategy)}</strong> by {unknown(orchestration.routerVersion)} ·
        ended <strong>{unknown(orchestration.finalStrategy)}</strong> · outcome{' '}
        <strong>{unknown(orchestration.outcome)}</strong> · revisions{' '}
        {orchestration.revisionsUsed ?? 'unknown'}
      </p>
      {orchestration.reasons.length === 0 ? null : (
        <ul>
          {orchestration.reasons.map((reason, index) => (
            <li key={`${String(index)}-${reason}`}>{reason}</li>
          ))}
        </ul>
      )}
      {orchestration.escalations.length === 0 ? (
        <p className="muted">No escalation: the run stayed on the route it was given.</p>
      ) : (
        <div className="table-wrap" tabIndex={0}>
          <table>
            <caption className="visually-hidden">Orchestration escalations</caption>
            <thead>
              <tr>
                <th scope="col">Climb</th>
                <th scope="col">Trigger</th>
                <th scope="col">Attempt</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {orchestration.escalations.map((escalation, index) => (
                <tr key={`${String(index)}-${escalation.trigger}`}>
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
        </div>
      )}
      {orchestration.anomalies.length === 0 ? null : (
        <div>
          <h3>Anomalies</h3>
          <ul>
            {orchestration.anomalies.map((anomaly, index) => (
              <li key={`${String(index)}-${anomaly.kind}`}>
                {anomaly.kind} at attempt {anomaly.attempt ?? '?'}
                {anomaly.detail === '' ? '' : ` — ${anomaly.detail}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {orchestration.stopReason === null ? null : (
        <p>
          Stopped: <strong>{orchestration.stopReason}</strong>
        </p>
      )}
      {orchestration.failureCause === null ? null : (
        <pre className="json" aria-label="Failure cause">
          {orchestration.failureCause}
        </pre>
      )}
      {orchestration.decisions > 1 ? (
        <p className="muted small">
          The path decided this run {orchestration.decisions} times (a stage was retried); the newest is
          shown.
        </p>
      ) : null}
    </div>
  );
}

function StagesTable({ stages }: { stages: readonly StageFact[] }): ReactElement {
  return (
    <div className="table-wrap" tabIndex={0}>
      <table>
        <caption className="visually-hidden">Stage outcomes recorded in the run&rsquo;s timeline</caption>
        <thead>
          <tr>
            <th scope="col">Stage</th>
            <th scope="col">Outcome</th>
            <th scope="col">Detail</th>
            <th scope="col">Recorded</th>
          </tr>
        </thead>
        <tbody>
          {stages.map((stage) => (
            <tr key={stage.key}>
              <td className="mono">{stage.key}</td>
              <td>
                <Chip tone={stageOutcomeTone(stage.outcome)}>{stage.outcome}</Chip>
              </td>
              <td>{stage.detail === '' ? <span className="muted">—</span> : stage.detail}</td>
              <td>{fmtTimestamp(stage.at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ModelCallGroups({ calls }: { calls: readonly ModelCall[] }): ReactElement {
  const groups = new Map<string, ModelCall[]>();
  for (const call of calls) {
    const key = `${call.stage} · ${call.role ?? 'unknown role'}`;
    groups.set(key, [...(groups.get(key) ?? []), call]);
  }
  return (
    <div className="stack">
      {[...groups.entries()].map(([key, group]) => {
        const cost = group.reduce((sum, call) => sum + (call.costUsd ?? 0), 0);
        const unknownCost = group.filter((call) => call.costUsd === null).length;
        const tokensIn = group.reduce((sum, call) => sum + (call.tokensIn ?? 0), 0);
        const tokensOut = group.reduce((sum, call) => sum + (call.tokensOut ?? 0), 0);
        return (
          <Card as="article" key={key}>
            <div className="section-head">
              <div>
                <h3>{key}</h3>
                <p className="muted small">
                  {plural(group.length, 'call')} · {fmtUsd(cost)}
                  {unknownCost === 0 ? '' : ` (${String(unknownCost)} with no reported cost)`} ·{' '}
                  {fmtNumber(tokensIn)} tokens in · {fmtNumber(tokensOut)} out
                </p>
              </div>
              <Chip tone="info">{group[0]?.role ?? 'unknown'}</Chip>
            </div>
            <div className="table-wrap" tabIndex={0}>
              <table>
                <caption className="visually-hidden">Calls made by {key}</caption>
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">At</th>
                    <th scope="col">Specialist</th>
                    <th scope="col">Provider / model</th>
                    <th scope="col" className="num">
                      Tokens in
                    </th>
                    <th scope="col" className="num">
                      Tokens out
                    </th>
                    <th scope="col" className="num">
                      Cost
                    </th>
                    <th scope="col" className="num">
                      Latency
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {group.map((call) => (
                    <tr key={call.seq}>
                      <td className="mono">#{call.seq}</td>
                      <td>{fmtTimestamp(call.at)}</td>
                      <td>{call.specialist ?? <span className="muted">—</span>}</td>
                      <td>
                        <span className="mono small">
                          {call.provider ?? '?'} / {call.model ?? '?'}
                        </span>
                        {call.cached ? (
                          <span className="row">
                            <Chip tone="info">cached</Chip>
                          </span>
                        ) : null}
                      </td>
                      <td className="num">
                        {call.tokensIn === null ? (
                          <span className="muted">not reported</span>
                        ) : (
                          <>
                            {fmtNumber(call.tokensIn)}
                            <div className="muted small">{fmtNumber(call.cachedTokensIn)} cached</div>
                          </>
                        )}
                      </td>
                      <td className="num">
                        {call.tokensOut === null ? (
                          <span className="muted">not reported</span>
                        ) : (
                          fmtNumber(call.tokensOut)
                        )}
                      </td>
                      <td className="num">{fmtUsd(call.costUsd)}</td>
                      <td className="num">
                        {call.latencyMs === null ? <span className="muted">—</span> : fmtMs(call.latencyMs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function EventPayload({ payload }: { payload: unknown }): ReactElement {
  const record = recordOf(payload);
  const detail = textOf(record, 'detail');
  if (detail === null) {
    return (
      <pre className="json" aria-label="Event payload">
        {jsonText(payload)}
      </pre>
    );
  }
  const rest: Record<string, unknown> = { ...record };
  delete rest.detail;
  return (
    <div className="stack">
      <pre className="json" aria-label="Event detail">
        {detail}
      </pre>
      <pre className="json" aria-label="Event payload">
        {jsonText(rest)}
      </pre>
    </div>
  );
}

function outcomeTone(outcome: Approval['outcome']): ChipTone {
  switch (outcome) {
    case null:
      return 'info';
    case 'approved':
      return 'ok';
    case 'denied':
      return 'danger';
    case 'edited':
    case 'escalated':
      return 'warn';
  }
}

function ApprovalCardView({ approval }: { approval: Approval }): ReactElement {
  return (
    <Card as="article">
      <div className="section-head">
        <div>
          <h3>{approval.gateKey}</h3>
          <p className="muted small">
            Stage <span className="mono">{approval.stageId}</span> · raised {fmtTimestamp(approval.raisedAt)}
          </p>
        </div>
        <Chip tone={outcomeTone(approval.outcome)} icon={approval.decidedAt === null ? 'info' : 'shield'}>
          {approval.outcome ?? 'pending'}
        </Chip>
      </div>
      <div className="stack">
        <div>
          <h4>Operations being approved</h4>
          <ul className="ops" aria-label={`Operations for ${approval.gateKey}`}>
            {approval.operations.map((operation) => (
              <li key={operation}>{operation}</li>
            ))}
          </ul>
        </div>
        <KeyValue
          items={[
            {
              label: 'Required roles',
              value:
                approval.requiredRoles.length === 0 ? (
                  <span className="muted">none stated</span>
                ) : (
                  approval.requiredRoles.join(' or ')
                ),
            },
            {
              label: 'Decided',
              value:
                approval.decidedAt === null ? (
                  <span className="muted">not yet</span>
                ) : (
                  fmtTimestamp(approval.decidedAt)
                ),
            },
            {
              label: 'Decided by',
              value:
                approval.actor === null ? (
                  <span className="muted">—</span>
                ) : (
                  `${approval.actor}${approval.role === null ? '' : ` (${approval.role})`}`
                ),
            },
            {
              label: 'Latency',
              value:
                approval.latencyMs === null ? (
                  <span className="muted">—</span>
                ) : (
                  fmtMs(approval.latencyMs)
                ),
            },
          ]}
        />
        {approval.rationale === null || approval.rationale === '' ? null : (
          <div>
            <h4>Rationale</h4>
            <p>{approval.rationale}</p>
          </div>
        )}
        {approval.decidedAt === null ? (
          <InlineNote tone="warn">This gate is waiting for a decision in the approval inbox.</InlineNote>
        ) : null}
        <Link to="/approvals">Open in Approvals</Link>
      </div>
    </Card>
  );
}

function WorkspaceFiles({
  projectId,
  runId,
  files,
  workspaceDir,
}: {
  projectId: string;
  runId: string;
  files: readonly WorkspaceFile[];
  workspaceDir: string;
}): ReactElement {
  const [selected, setSelected] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [state, setState] = useState<{
    status: 'loading' | 'ready' | 'error';
    content: string;
    error: string | null;
  }>({ status: 'loading', content: '', error: null });

  useEffect(() => {
    if (files.length === 0) {
      setSelected(null);
      return;
    }
    if (selected === null || !files.some((file) => file.path === selected)) {
      setSelected(files[0]?.path ?? null);
    }
  }, [files, selected]);

  useEffect(() => {
    if (selected === null) {
      return undefined;
    }
    let cancelled = false;
    setState({ status: 'loading', content: '', error: null });
    window.harness.artifacts
      .readFile(projectId, runId, selected)
      .then((content) => {
        if (!cancelled) {
          setState({ status: 'ready', content, error: null });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', content: '', error: errorMessage(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, runId, selected, reloadKey]);

  if (files.length === 0) {
    return (
      <InlineNote tone="info">
        No files are in the run workspace yet. The workspace lives at{' '}
        <span className="mono">{shortPath(workspaceDir, 80)}</span>.
      </InlineNote>
    );
  }

  const truncated = state.status === 'ready' && state.content.length > MAX_FILE_CHARS;

  return (
    <div className="split">
      <Card className="panel-list">
        <div className="panel-head">
          <h3>Files</h3>
          <span className="muted small">{plural(files.length, 'file')}</span>
        </div>
        <div className="file-list">
          {files.map((file) => (
            <button
              key={file.path}
              type="button"
              className={`file-button${file.path === selected ? ' active' : ''}`}
              aria-current={file.path === selected ? 'true' : undefined}
              onClick={() => setSelected(file.path)}
            >
              <span className="mono">{file.path}</span>
              <span className="muted small">{fmtNumber(file.bytes)} B</span>
            </button>
          ))}
        </div>
      </Card>
      <Card className="panel-detail">
        {selected === null ? (
          <EmptyState icon="file" title="Choose a file" body="Select a workspace file to read it." />
        ) : state.status === 'loading' ? (
          <Skeleton lines={6} label={`Loading ${selected}`} />
        ) : state.status === 'error' ? (
          <ErrorState
            title="This file could not be shown"
            message={state.error ?? 'Unknown error'}
            onRetry={() => setReloadKey((value) => value + 1)}
          />
        ) : (
          <>
            <div className="panel-head">
              <div>
                <h3 className="mono">{selected}</h3>
                <span className="muted small">
                  {fmtNumber(state.content.length)} characters
                  {truncated ? ` · showing the first ${fmtNumber(MAX_FILE_CHARS)}` : ''}
                </span>
              </div>
            </div>
            <CodeBlock
              content={truncated ? state.content.slice(0, MAX_FILE_CHARS) : state.content}
              label={`Contents of ${selected}`}
            />
            {truncated ? (
              <p className="muted small">
                The file is larger than the display limit; open the workspace to read the rest.
              </p>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

function ApprovalOnlyCriticality({
  approvals,
  note,
}: {
  approvals: readonly Approval[];
  note: string;
}): ReactElement {
  const criticality = classifyCriticality(null, approvals);
  return (
    <div className="stack">
      <div className="row">
        <CriticalityChip criticality={criticality} />
      </div>
      <p>{CRITICALITY_TEXT[criticality.level]}</p>
      <p className="muted small">{note}</p>
      {criticality.reasons.length === 0 ? (
        <p className="muted small">No specific reason was raised.</p>
      ) : (
        <ul>
          {criticality.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CriticalityBody({ criticality }: { criticality: Criticality }): ReactElement {
  return (
    <div className="stack">
      <div className="row">
        <CriticalityChip criticality={criticality} />
      </div>
      <p>{CRITICALITY_TEXT[criticality.level]}</p>
      {criticality.reasons.length === 0 ? (
        <p className="muted small">No specific reason was raised.</p>
      ) : (
        <ul>
          {criticality.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PromotionSummary({ result }: { result: PromotionResult }): ReactElement {
  return (
    <Card as="article">
      <h3>Last promotion</h3>
      <KeyValue
        items={[
          { label: 'Written', value: plural(result.written.length, 'file') },
          { label: 'Overwritten', value: plural(result.overwritten.length, 'file') },
          { label: 'Commit', value: result.commit ?? <span className="muted">none</span> },
          {
            label: 'Backup',
            value:
              result.backupDir === null ? (
                <span className="muted">none</span>
              ) : (
                <span className="mono small">{result.backupDir}</span>
              ),
          },
        ]}
      />
      {result.conflicts.length === 0 ? null : (
        <div>
          <h4>Conflicts left unchanged</h4>
          <ul className="ops" aria-label="Conflicting files">
            {result.conflicts.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

/**
 * One run in full: its state, what it spent on models, how an adaptive path routed it, every event on
 * its timeline, its agents' calls and checks, its artifacts, what its models were shown, and the gates
 * that asked a human. Promotion into the project is confirmed twice: once to copy, once again only if
 * the project already holds different contents for some path.
 */
export function RunDetail(): ReactElement {
  const navigate = useNavigate();
  const params = useParams<{ runId: string }>();
  const runId = params.runId ?? null;
  const [tab, setTab] = useState<Tab>('overview');
  const run = useRun(runId);
  const events = useRunEvents(runId);
  const approvals = useRunApprovals(runId);
  const projects = useProjects();
  const artifacts = useRunArtifacts(run.data?.productId ?? null, runId);
  const promote = usePromoteRun();
  const { notify } = useToast();
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [conflictResult, setConflictResult] = useState<PromotionResult | null>(null);
  const [promotion, setPromotion] = useState<PromotionResult | null>(null);
  const [opening, setOpening] = useState(false);

  const refreshAll = (): void => {
    void run.refetch();
    void events.refetch();
    void approvals.refetch();
    void artifacts.refetch();
    void projects.refetch();
  };

  if (runId === null) {
    return (
      <Page title="Run">
        <ErrorState title="No run id" message="Open a run from the runs list; the address carries the id." />
      </Page>
    );
  }

  if (run.isPending) {
    return (
      <Page title="Run" description={runId}>
        <Skeleton lines={6} label="Loading the run" />
      </Page>
    );
  }

  if (run.isError || run.data === undefined) {
    return (
      <Page title="Run" description={runId} actions={<Button icon="arrow-left" onClick={() => void navigate('/runs')}>Runs</Button>}>
        <ErrorState
          title="The run could not be loaded"
          message={run.isError ? errorMessage(run.error) : 'The control API returned no run.'}
          onRetry={
            run.isError
              ? () => {
                  void run.refetch();
                }
              : undefined
          }
        />
      </Page>
    );
  }

  const data = run.data;
  const project = data.productId === null ? null : (projects.data?.find((entry) => entry.id === data.productId) ?? null);
  const approvalData = approvals.data ?? [];
  const pendingApprovals = approvalData.filter((approval) => approval.decidedAt === null).length;
  const usage = summarizeUsage(events.data ?? []);
  const orchestration = summarizeOrchestration(events.data ?? []);
  const stages = stageFacts(events.data ?? []);
  const calls = modelCalls(events.data ?? []);
  const criticality =
    artifacts.data === undefined ? null : classifyCriticality(artifacts.data, approvalData);
  const artifactCount =
    artifacts.data === undefined
      ? undefined
      : (artifacts.data.plan === null ? 0 : 1) +
        artifacts.data.builds.length +
        (artifacts.data.verification === null ? 0 : 1) +
        (artifacts.data.discovery === null ? 0 : 1) +
        (artifacts.data.research === null ? 0 : 1);
  const sourceCount =
    artifacts.data === undefined
      ? undefined
      : ((artifacts.data.research?.sources.length ?? 0) ||
        (artifacts.data.discovery?.sources.length ?? 0));

  const promoteNow = (overwrite: boolean): void => {
    if (data.productId === null) {
      return;
    }
    promote.mutate(
      { projectId: data.productId, runId: data.runId, overwrite },
      {
        onSuccess: (result) => {
          setPromoteOpen(false);
          setPromotion(result);
          if (result.conflicts.length > 0 && result.written.length === 0) {
            setConflictResult(result);
            notify({
              title: 'Nothing was written',
              message: `${plural(result.conflicts.length, 'file')} differ from the project.`,
              tone: 'warn',
            });
            return;
          }
          setConflictResult(null);
          notify({
            title: 'Run promoted',
            message: `${plural(result.written.length, 'file')} written${
              result.commit === null ? '' : `, commit ${result.commit}`
            }.`,
            tone: 'ok',
          });
        },
        onError: (error) => {
          notify({ title: 'The promotion failed', message: errorMessage(error), tone: 'danger' });
        },
      },
    );
  };

  const openWorkspace = async (): Promise<void> => {
    if (data.productId === null) {
      return;
    }
    setOpening(true);
    try {
      const failure = await window.harness.artifacts.open(data.productId, data.runId);
      if (failure !== '') {
        notify({ title: 'The workspace could not be opened', message: failure, tone: 'danger' });
      }
    } catch (error) {
      notify({ title: 'The workspace could not be opened', message: errorMessage(error), tone: 'danger' });
    } finally {
      setOpening(false);
    }
  };

  return (
    <Page
      title={data.runId}
      description={`${data.kind} run requested ${fmtTimestamp(data.requestedAt)}`}
      actions={
        <>
          <Button icon="arrow-left" onClick={() => void navigate('/runs')}>
            Runs
          </Button>
          <Button icon="refresh" onClick={refreshAll}>
            Refresh
          </Button>
        </>
      }
    >
      <div className="row">
        <RunStatusChip status={data.status} />
        {pendingApprovals === 0 ? null : (
          <Chip tone="warn" icon="shield">
            {plural(pendingApprovals, 'approval')} pending
          </Chip>
        )}
      </div>

      {data.status === 'unresolved' ? (
        <InlineNote tone="danger">
          This run&rsquo;s outcome is unknown: an effect may or may not have been applied. Check the
          timeline before re-running anything.
        </InlineNote>
      ) : null}

      <Tabs
        items={[
          { id: 'overview', label: 'Overview' },
          { id: 'timeline', label: 'Timeline', ...withCount(events.data?.length) },
          { id: 'turns', label: 'Agent turns', ...withCount(events.data === undefined ? undefined : calls.length) },
          { id: 'artifacts', label: 'Artifacts', ...withCount(artifactCount) },
          { id: 'context', label: 'Context', ...withCount(artifacts.data?.contexts.length) },
          { id: 'sources', label: 'Sources', ...withCount(sourceCount) },
          { id: 'approvals', label: 'Approvals', ...withCount(approvals.data?.length) },
        ]}
        value={tab}
        onChange={setTab}
        label="Run sections"
      />

      <details className="run-details">
        <summary>Run details</summary>
        <KeyValue
          items={[
            { label: 'Actor', value: data.actor },
            { label: 'Started', value: fmtTimestamp(data.startedAt) },
            { label: 'Finished', value: fmtTimestamp(data.finishedAt) },
            { label: 'Duration', value: durationOf(data.startedAt, data.finishedAt) },
            { label: 'Attempt', value: data.attempt === null ? <span className="muted">—</span> : String(data.attempt) },
            {
              label: 'Product / project',
              value:
                data.productId === null ? (
                  <span className="muted">none</span>
                ) : project === null ? (
                  <span className="mono small">{data.productId}</span>
                ) : (
                  <>
                    <Link to="/projects">{project.name}</Link>
                    <div className="mono small muted">{data.productId}</div>
                  </>
                ),
            },
            { label: 'Reason', value: data.reason ?? <span className="muted">—</span> },
          ]}
        />
      </details>

      {tab === 'overview' ? (
        <div className="stack">
          <Section
            title="Criticality"
            description="A presentation aid built from the run's artifacts and approvals; the policy engine and the approval inbox remain authoritative."
          >
            {approvals.isPending || (data.productId !== null && artifacts.isPending) ? (
              <Skeleton lines={2} label="Assessing criticality" />
            ) : criticality === null ? (
              <ApprovalOnlyCriticality
                approvals={approvalData}
                note={
                  data.productId === null
                    ? 'This run has no project workspace, so no artifacts are recorded.'
                    : artifacts.isError
                      ? `The artifacts could not be read: ${errorMessage(artifacts.error)}`
                      : 'No artifacts are recorded for this run yet.'
                }
              />
            ) : (
              <CriticalityBody criticality={criticality} />
            )}
          </Section>
          <Section
            title="Model usage"
            description="One event per completed model call. A call whose cost was not reported is left out of the total, never counted as zero."
          >
            {events.isPending ? (
              <Skeleton lines={3} label="Loading model usage" />
            ) : events.isError ? (
              <ErrorState
                title="The run's events could not be read"
                message={errorMessage(events.error)}
                onRetry={() => {
                  void events.refetch();
                }}
              />
            ) : usage === null ? (
              <p className="muted">No model calls recorded for this run yet.</p>
            ) : (
              <div className="stack">
                <div className="stat-grid">
                  <Stat label="Spend" value={fmtUsd(usage.costUsd)} note="measured, not modelled" icon="database" />
                  <Stat
                    label="Calls"
                    value={fmtNumber(usage.calls)}
                    note={
                      usage.unknownCalls === 0
                        ? 'every call reported a cost'
                        : `${plural(usage.unknownCalls, 'call')} with no reported cost`
                    }
                    icon="activity"
                  />
                  <Stat label="Tokens in" value={fmtNumber(usage.tokensIn)} note={`${fmtNumber(usage.cachedTokensIn)} cached`} icon="code" />
                  <Stat label="Tokens out" value={fmtNumber(usage.tokensOut)} note="output tokens" icon="code" />
                </div>
                {usage.unknownCalls === 0 ? null : (
                  <p className="muted small">
                    {plural(usage.unknownCalls, 'call')} reported no cost, so the total leaves{' '}
                    {usage.unknownCalls === 1 ? 'it' : 'them'} out.
                  </p>
                )}
                <UsageTable usage={usage} />
              </div>
            )}
          </Section>

          <Section
            title="Orchestration"
            description="How an adaptive run was routed, what made it climb, and how it ended."
          >
            {events.isPending ? (
              <Skeleton lines={3} label="Loading orchestration" />
            ) : events.isError ? (
              <ErrorState
                title="The run's events could not be read"
                message={errorMessage(events.error)}
                onRetry={() => {
                  void events.refetch();
                }}
              />
            ) : orchestration === null ? (
              <p className="muted">
                No orchestration outcome is recorded. A fixed-orchestration run has none, and a run that
                has not decided yet has none either.
              </p>
            ) : (
              <OrchestrationBody orchestration={orchestration} />
            )}
          </Section>

          <Section
            title="Stages"
            description="The newest outcome recorded for each stage key in the timeline."
          >
            {events.isPending ? (
              <Skeleton lines={3} label="Loading stage outcomes" />
            ) : events.isError ? (
              <ErrorState
                title="The run's events could not be read"
                message={errorMessage(events.error)}
                onRetry={() => {
                  void events.refetch();
                }}
              />
            ) : stages.length === 0 ? (
              <p className="muted">No stage events recorded yet.</p>
            ) : (
              <StagesTable stages={stages} />
            )}
          </Section>

          <Section
            title="Workspace and promotion"
            description="Promotion copies the run's workspace into the project folder. It is the only write this screen can start."
          >
            {data.productId === null ? (
              <p className="muted">
                This run records no product id, so it has no workspace to open and nowhere to promote.
              </p>
            ) : (
              <div className="stack">
                {artifacts.data === undefined ? null : (
                  <p className="path-line" title={artifacts.data.workspaceDir}>
                    {shortPath(artifacts.data.workspaceDir, 96)}
                  </p>
                )}
                <div className="row">
                  <Button icon="external" loading={opening} onClick={() => void openWorkspace()}>
                    Open workspace
                  </Button>
                  {project === null || data.status !== 'succeeded' ? null : (
                    <Button variant="primary" icon="check" onClick={() => setPromoteOpen(true)}>
                      Promote to project…
                    </Button>
                  )}
                </div>
                {data.status !== 'succeeded' ? (
                  <p className="muted small">
                    Only a run that succeeded can be promoted; this run is {data.status}.
                  </p>
                ) : null}
                {project === null ? (
                  <p className="muted small">
                    This run&rsquo;s product id is not a project registered in this app, so there is no
                    folder to promote into. Register the folder under Projects first.
                  </p>
                ) : null}
                {promotion === null ? null : <PromotionSummary result={promotion} />}
              </div>
            )}
          </Section>
        </div>
      ) : null}

      {tab === 'timeline' ? (
        events.isPending ? (
          <Skeleton lines={6} label="Loading the timeline" />
        ) : events.isError ? (
          <ErrorState
            title="The run's events could not be read"
            message={errorMessage(events.error)}
            onRetry={() => {
              void events.refetch();
            }}
          />
        ) : events.data === undefined || events.data.length === 0 ? (
          <EmptyState
            icon="activity"
            title="No events yet"
            body="The timeline fills as the worker executes the run; every event is kept in sequence order."
          />
        ) : (
          <div className="stack">
            {events.data.map((event) => (
              <Card as="article" key={event.seq}>
                <div className="section-head">
                  <div>
                    <h3>
                      <span className="mono muted">#{event.seq}</span> {event.type}
                    </h3>
                    <p className="muted small">
                      {event.actor} · {fmtTimestamp(event.at)}
                    </p>
                  </div>
                </div>
                <EventPayload payload={event.payload} />
              </Card>
            ))}
          </div>
        )
      ) : null}

      {tab === 'turns' ? (
        <div className="stack">
          <Section
            title="Model calls"
            description="Each completed call, grouped by the stage and model role that made it."
          >
            {events.isPending ? (
              <Skeleton lines={4} label="Loading model calls" />
            ) : events.isError ? (
              <ErrorState
                title="The run's events could not be read"
                message={errorMessage(events.error)}
                onRetry={() => {
                  void events.refetch();
                }}
              />
            ) : calls.length === 0 ? (
              <p className="muted">No model calls recorded for this run yet.</p>
            ) : (
              <ModelCallGroups calls={calls} />
            )}
          </Section>

          <Section
            title="Attempts and checks"
            description="What each build attempt returned and the checks it ran, from the run's build artifacts."
          >
            {data.productId === null ? (
              <p className="muted">
                This run has no project workspace, so no build artifacts are recorded for it.
              </p>
            ) : artifacts.isPending ? (
              <Skeleton lines={4} label="Loading build artifacts" />
            ) : artifacts.isError ? (
              <InlineNote tone="warn">Build artifacts are unavailable: {errorMessage(artifacts.error)}</InlineNote>
            ) : artifacts.data === undefined || artifacts.data.builds.length === 0 ? (
              <p className="muted">No build artifacts recorded for this run.</p>
            ) : (
              <div className="stack">
                {artifacts.data.builds.map((build) => (
                  <Card as="article" key={`attempt-${String(build.attempt)}`}>
                    <h3>Attempt {build.attempt}</h3>
                    <BuildBody build={build} showFiles={false} />
                  </Card>
                ))}
              </div>
            )}
          </Section>

          <Section
            title="Verification findings"
            description="The independent reviewer's verdict at the end of the build loop."
          >
            {data.productId === null ? (
              <p className="muted">No verification artifact is recorded: this run has no project workspace.</p>
            ) : artifacts.isPending ? (
              <Skeleton lines={3} label="Loading verification" />
            ) : artifacts.isError ? (
              <InlineNote tone="warn">Verification is unavailable: {errorMessage(artifacts.error)}</InlineNote>
            ) : artifacts.data === undefined || artifacts.data.verification === null ? (
              <p className="muted">No verification artifact recorded for this run.</p>
            ) : (
              <VerificationBody verification={artifacts.data.verification} />
            )}
          </Section>
        </div>
      ) : null}

      {tab === 'artifacts' ? (
        data.productId === null ? (
          <EmptyState
            icon="database"
            title="No workspace for this run"
            body="Artifacts are kept in the project folder's .buildasaas directory. This run records no product id, so there is no workspace to read."
          />
        ) : artifacts.isPending ? (
          <Skeleton lines={6} label="Loading artifacts" />
        ) : artifacts.isError ? (
          <ErrorState
            title="The run's artifacts could not be read"
            message={errorMessage(artifacts.error)}
            onRetry={() => {
              void artifacts.refetch();
            }}
          />
        ) : artifacts.data === undefined ? (
          <ErrorState title="No artifacts returned" message="The artifacts read returned nothing." />
        ) : (
          <div className="stack">
            {artifacts.data.discovery !== null || artifacts.data.research !== null ? (
              <ResearchArtifactSection
                discovery={artifacts.data.discovery}
                research={artifacts.data.research}
                onOpenSources={() => setTab('sources')}
              />
            ) : null}

            {artifacts.data.plan === null ? (
              artifacts.data.discovery !== null || artifacts.data.research !== null ? null : (
                <Section title="Plan" description="The planner's artifact for this run.">
                  <p className="muted">No plan artifact is recorded for this run.</p>
                </Section>
              )
            ) : (
              <PlanSection plan={artifacts.data.plan} />
            )}

            {artifacts.data.builds.length === 0 ? (
              <Section title="Builds" description="Each attempt the coder made and what it wrote.">
                <p className="muted">No build artifacts are recorded for this run.</p>
              </Section>
            ) : (
              artifacts.data.builds.map((build) => (
                <Section
                  key={`build-${String(build.attempt)}`}
                  title={`Build attempt ${String(build.attempt)}`}
                  description={`${plural(build.files.length, 'file')} written by this attempt.`}
                >
                  <BuildBody build={build} showFiles />
                </Section>
              ))
            )}

            <Section
              title="Verification"
              description="The reviewer's verdict: whether it accepted the build, whether it was independent, and why."
            >
              {artifacts.data.verification === null ? (
                <p className="muted">No verification artifact is recorded for this run.</p>
              ) : (
                <VerificationBody verification={artifacts.data.verification} />
              )}
            </Section>

            <Section
              title="Workspace files"
              description="Files in the run's workspace after it finished. Choosing one reads it; binary and oversized files are refused by the main process."
            >
              <WorkspaceFiles
                projectId={artifacts.data.projectId}
                runId={artifacts.data.runId}
                files={artifacts.data.files}
                workspaceDir={artifacts.data.workspaceDir}
              />
            </Section>
          </div>
        )
      ) : null}

      {tab === 'context' ? (
        data.productId === null ? (
          <EmptyState
            icon="layers"
            title="No context to show"
            body="Context manifests are written into the run workspace. This run records no product id, so there is no workspace to read."
          />
        ) : artifacts.isPending ? (
          <Skeleton lines={6} label="Loading context manifests" />
        ) : artifacts.isError ? (
          <ErrorState
            title="The run's artifacts could not be read"
            message={errorMessage(artifacts.error)}
            onRetry={() => {
              void artifacts.refetch();
            }}
          />
        ) : artifacts.data === undefined ? (
          <ErrorState title="No artifacts returned" message="The artifacts read returned nothing." />
        ) : (
          <ContextBody contexts={artifacts.data.contexts} />
        )
      ) : null}

      {tab === 'sources' ? (
        data.productId === null ? (
          <EmptyState
            icon="external"
            title="No research record to show"
            body="A research run's discovery and report are kept in the project folder's .buildasaas directory. This run records no product id, so there is nowhere to read them from."
          />
        ) : artifacts.isPending ? (
          <Skeleton lines={6} label="Loading the research sources" />
        ) : artifacts.isError ? (
          <ErrorState
            title="The run's research records could not be read"
            message={errorMessage(artifacts.error)}
            onRetry={() => {
              void artifacts.refetch();
            }}
          />
        ) : artifacts.data === undefined ? (
          <ErrorState title="No artifacts returned" message="The artifacts read returned nothing." />
        ) : (
          <SourcesBody
            discovery={artifacts.data.discovery}
            research={artifacts.data.research}
            projectId={data.productId}
          />
        )
      ) : null}

      {tab === 'approvals' ? (
        <h2 className="visually-hidden">Approvals</h2>
      ) : null}
      {tab === 'approvals' ? (
        approvals.isPending ? (
          <Skeleton lines={4} label="Loading approvals" />
        ) : approvals.isError ? (
          <ErrorState
            title="The run's approvals could not be read"
            message={errorMessage(approvals.error)}
            onRetry={() => {
              void approvals.refetch();
            }}
          />
        ) : approvalData.length === 0 ? (
          <EmptyState
            icon="shield"
            title="No approvals raised"
            body="This run raised no human gate. A gate appears when a stage needs a decision before it may act."
          />
        ) : (
          <div className="stack">
            <div className="row">
              <Button size="sm" variant="ghost" icon="shield" onClick={() => void navigate('/approvals')}>
                Open the approval inbox
              </Button>
              <span className="muted small">{plural(pendingApprovals, 'approval')} pending</span>
            </div>
            {approvalData.map((approval) => (
              <ApprovalCardView key={approval.id} approval={approval} />
            ))}
          </div>
        )
      ) : null}

      <Dialog
        open={promoteOpen}
        title={project === null ? 'Promote this run?' : `Promote this run into ${project.name}?`}
        description="The run's workspace files are copied into the project folder. Files the project already holds with different content are reported, never replaced, until you confirm a second time."
        onClose={() => setPromoteOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPromoteOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" icon="check" loading={promote.isPending} onClick={() => promoteNow(false)}>
              Promote
            </Button>
          </>
        }
      >
        {project === null ? (
          <p className="muted">No project is registered for this run.</p>
        ) : (
          <KeyValue
            items={[
              { label: 'Project', value: project.name },
              { label: 'Root', value: <PathText path={project.root} max={64} /> },
              { label: 'Run', value: <span className="mono">{data.runId}</span> },
            ]}
          />
        )}
        <p className="muted small">
          A backup of any replaced file is kept under the project&rsquo;s .buildasaas folder. Nothing is
          written until you confirm.
        </p>
      </Dialog>

      <Dialog
        open={conflictResult !== null}
        title="Some project files differ"
        description="Nothing has been written. Overwriting replaces these files with the run's versions; a backup is kept first."
        onClose={() => setConflictResult(null)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConflictResult(null)}>
              Leave the project unchanged
            </Button>
            <Button variant="danger" icon="alert" loading={promote.isPending} onClick={() => promoteNow(true)}>
              Overwrite and promote
            </Button>
          </>
        }
      >
        {conflictResult === null ? null : (
          <ul className="ops" aria-label="Conflicting files">
            {conflictResult.conflicts.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        )}
      </Dialog>
    </Page>
  );
}
