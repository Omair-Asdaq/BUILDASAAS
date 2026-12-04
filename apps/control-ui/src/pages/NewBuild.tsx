import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  AgentTaskSchema,
  CreateRunBodySchema,
  RUN_KINDS,
  ResearchRequestSchema,
  SOURCE_CATEGORIES,
  agentPathStages,
  productStages,
  researchStages,
} from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote, Pill } from '../components';

const EXAMPLE_STAGES = JSON.stringify([{ key: 'plan', action: 'read', resource: 'repo' }], null, 2);

const EXAMPLE_TASK =
  'Create slugify.js exporting slugify(text) (ES module, no dependencies) that lowercases text, ' +
  'turns runs of spaces/punctuation into single hyphens and trims hyphens from both ends. ' +
  'Add slugify.test.js using node:test with at least 4 cases, and a package.json with "type":"module".';

const EXAMPLE_SOURCES = [
  'community https://news.ycombinator.com/item?id=…',
  'review https://…',
  'https://… (no category = market)',
].join('\n');

type Mode = 'task' | 'research' | 'stages';

/**
 * One source per line: an optional category, then an https url. Returns the parsed sources, or the
 * first line it could not read, so a typo is named rather than dropped.
 */
export function parseSourceLines(
  text: string,
):
  { sources: { url: string; category: (typeof SOURCE_CATEGORIES)[number] }[] } | { error: string } {
  const sources: { url: string; category: (typeof SOURCE_CATEGORIES)[number] }[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      continue;
    }
    const parts = line.split(/\s+/);
    const first = parts[0] ?? '';
    const category = SOURCE_CATEGORIES.find((known) => known === first.toLowerCase());
    const url = category === undefined ? first : (parts[1] ?? '');
    if (!/^https:\/\/\S+$/.test(url) || parts.length > (category === undefined ? 1 : 2)) {
      return {
        error: `Not a source line: “${line}” — write an https url, optionally after a category.`,
      };
    }
    sources.push({ url, category: category ?? 'market' });
  }
  return { sources };
}

/** The mockup's application types. They choose which stages the run is built from, nothing else. */
const APPLICATION_TYPES = [
  { id: 'web', label: 'Web application', hint: 'Builds and tests a Node project in the sandbox' },
  { id: 'api', label: 'API / service', hint: 'Same agent path, briefed as a service' },
  { id: 'cli', label: 'CLI tool', hint: 'Same agent path, briefed as a command-line tool' },
] as const;

const TECH_PREFERENCES = [
  { id: 'recommend', label: 'Recommend for me' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'python', label: 'Python' },
  { id: 'other', label: 'Other' },
] as const;

type ApplicationType = (typeof APPLICATION_TYPES)[number]['id'];
type TechPreference = (typeof TECH_PREFERENCES)[number]['id'];

function sentenceFor(application: ApplicationType, preference: TechPreference): string {
  const kind =
    application === 'api'
      ? 'an HTTP service'
      : application === 'cli'
        ? 'a command-line tool'
        : 'a web application';
  const tech =
    preference === 'recommend'
      ? 'Choose the stack you judge best and say why in one line.'
      : preference === 'typescript'
        ? 'Use TypeScript on Node (ES modules, no build step beyond tsc).'
        : preference === 'python'
          ? 'Use Python 3 with the standard library only.'
          : 'Use whatever you judge best and say why in one line.';
  return `Treat this as ${kind}. ${tech}`;
}

/**
 * The mockup's *Project brief*, which is the agent path's task with a little more structure.
 *
 * Every field maps onto the existing contract: the brief and the two extra sentences become the stage
 * `spec`, the project name becomes `productId` (which is what groups it on Projects), and the mode
 * picker chooses which stage list is built. **No new contract fields**: the API's schema is unchanged.
 */
export function NewBuildPage(): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('task');
  const [brief, setBrief] = useState('');
  const [projectName, setProjectName] = useState('');
  const [application, setApplication] = useState<ApplicationType>('web');
  const [preference, setPreference] = useState<TechPreference>('recommend');
  const [goal, setGoal] = useState('');
  const [market, setMarket] = useState('');
  const [geography, setGeography] = useState('');
  const [sourceLines, setSourceLines] = useState('');
  const [draftSpec, setDraftSpec] = useState(false);
  const [buildScope, setBuildScope] = useState(false);
  const [kind, setKind] = useState<string>('build');
  const [stages, setStages] = useState(EXAMPLE_STAGES);
  const [problem, setProblem] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: Parameters<typeof client.createRun>[0]) => client.createRun(body),
    onSuccess: async (runId) => {
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      void navigate(`/runs/${encodeURIComponent(runId)}`);
    },
  });

  /** The task text the agent path is given: the brief, plus the two structural sentences. */
  const composedTask = (): string => `${brief.trim()}\n\n${sentenceFor(application, preference)}`;

  const stagesFor = (): unknown => {
    if (mode === 'task') {
      // What the operator wrote is what is checked: the two structural sentences appended below are
      // always long enough, so validating the composed text would let "do it" through.
      const described = AgentTaskSchema.safeParse(brief.trim());
      if (!described.success) {
        setProblem('Describe the project in at least 10 characters (at most 20,000).');
        return undefined;
      }
      return agentPathStages(composedTask());
    }
    if (mode === 'research') {
      const parsed = parseSourceLines(sourceLines);
      if ('error' in parsed) {
        setProblem(parsed.error);
        return undefined;
      }
      const request = ResearchRequestSchema.safeParse({
        goal,
        market,
        sources: parsed.sources,
        ...(geography.trim() === ''
          ? {}
          : {
              geography: geography
                .split(',')
                .map((entry) => entry.trim())
                .filter((entry) => entry !== ''),
            }),
      });
      if (!request.success) {
        setProblem(
          request.error.issues
            .map((issue) => `${issue.path.join('.') || 'request'}: ${issue.message}`)
            .join('; '),
        );
        return undefined;
      }
      return draftSpec && buildScope
        ? productStages(request.data)
        : researchStages(request.data, { draftSpec });
    }
    try {
      return JSON.parse(stages) as unknown;
    } catch {
      setProblem('Stages must be valid JSON.');
      return undefined;
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const parsedStages = stagesFor();
    if (parsedStages === undefined) {
      return;
    }
    const body = CreateRunBodySchema.safeParse({
      kind:
        mode === 'task'
          ? 'build'
          : mode === 'research'
            ? draftSpec && buildScope
              ? 'product'
              : 'research'
            : kind,
      stages: parsedStages,
      ...(projectName.trim() === '' ? {} : { productId: projectName.trim() }),
    });
    if (!body.success) {
      setProblem(
        body.error.issues
          .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
          .join('; '),
      );
      return;
    }
    setProblem(null);
    create.mutate(body.data);
  };

  const switchTo = (next: Mode): void => {
    setMode(next);
    setProblem(null);
  };

  const modeButton = (value: Mode, label: string): ReactElement => (
    <button
      type="button"
      className={mode === value ? 'btn primary small' : 'btn ghost small'}
      aria-pressed={mode === value}
      onClick={() => switchTo(value)}
    >
      {label}
    </button>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Create a new build</h1>
          <p>Describe your product. Review the plan before execution begins.</p>
        </div>
        <div className="page-head-actions">
          <span className="search-pill" aria-hidden="true">
            ⌕ Search projects, runs, knowledge…
          </span>
        </div>
      </div>

      <div className="home-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) 305px' }}>
        <form className="card" onSubmit={submit} aria-label="project brief">
          <div className="card-head">
            <h2>Project brief</h2>
            <div className="row" role="group" aria-label="How to start the run">
              {modeButton('task', 'Describe a task')}
              {modeButton('research', 'Research')}
              {modeButton('stages', 'Advanced: stages')}
            </div>
          </div>

          {mode === 'task' ? (
            <>
              <span className="field-legend">What are you building?</span>
              <label style={{ marginTop: 10 }}>
                Describe your idea
                <textarea
                  value={brief}
                  onChange={(event) => setBrief(event.target.value)}
                  rows={7}
                  placeholder={
                    'Example: A subscription platform for independent fitness studios, with class ' +
                    'scheduling, a member portal and Stripe billing.'
                  }
                  style={{ minHeight: 180 }}
                />
                <span className="hint">
                  The coder plans and writes it, the tests run in the sandbox, and an independent
                  reviewer judges the change. A run that cannot converge within its revisions asks you
                  in Approvals.
                </span>
              </label>
              <button
                type="button"
                className="btn ghost small"
                style={{ marginTop: 8 }}
                onClick={() => setBrief(EXAMPLE_TASK)}
              >
                Use the small reference brief
              </button>
              <div className="grid-2" style={{ marginTop: 20 }}>
                <label>
                  Project name
                  <input
                    value={projectName}
                    onChange={(event) => setProjectName(event.target.value)}
                    placeholder="StudioFlow"
                  />
                  <span className="hint">
                    Groups the runs on Projects. Letters, digits and . _ : - only when given.
                  </span>
                </label>
                <label>
                  Application type
                  <select
                    value={application}
                    onChange={(event) => setApplication(event.target.value as ApplicationType)}
                  >
                    {APPLICATION_TYPES.map((type) => (
                      <option key={type.id} value={type.id}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                  <span className="hint">
                    {APPLICATION_TYPES.find((type) => type.id === application)?.hint}
                  </span>
                </label>
              </div>
              <span className="field-legend" style={{ display: 'block', marginTop: 22 }}>
                Technology preference
              </span>
              <div className="choice-row" style={{ marginTop: 10 }}>
                {TECH_PREFERENCES.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className="choice"
                    aria-pressed={preference === option.id}
                    onClick={() => setPreference(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </>
          ) : mode === 'research' ? (
            <>
              <div className="grid-2">
                <label>
                  Goal
                  <input
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                    placeholder="Find the biggest pains in small-business invoicing"
                  />
                </label>
                <label>
                  Market
                  <input
                    value={market}
                    onChange={(event) => setMarket(event.target.value)}
                    placeholder="invoicing software"
                  />
                </label>
              </div>
              <label style={{ marginTop: 14 }}>
                Geography <span className="hint">(optional, comma-separated)</span>
                <input value={geography} onChange={(event) => setGeography(event.target.value)} />
              </label>
              <label style={{ marginTop: 14 }}>
                Project name <span className="hint">(optional)</span>
                <input
                  value={projectName}
                  onChange={(event) => setProjectName(event.target.value)}
                  placeholder="StudioFlow"
                />
              </label>
              <label style={{ marginTop: 14 }}>
                Sources <span className="hint">(one per line)</span>
                <textarea
                  value={sourceLines}
                  onChange={(event) => setSourceLines(event.target.value)}
                  rows={6}
                  spellCheck={false}
                  placeholder={EXAMPLE_SOURCES}
                  style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}
                />
                <span className="hint">
                  Each page is read only if its robots.txt allows it, and the extractor keeps a piece
                  of evidence only when it can quote the page word for word. Categories:{' '}
                  {SOURCE_CATEGORIES.join(', ')}.
                </span>
              </label>
              <label className="check" style={{ marginTop: 14 }}>
                <input
                  type="checkbox"
                  checked={draftSpec}
                  onChange={(event) => setDraftSpec(event.target.checked)}
                />
                Draft a build specification from the top problem, for my approval
              </label>
              <p className="muted" style={{ fontSize: 12 }}>
                Every requirement must cite a quote the research verified; the brief then waits in
                Approvals, and nothing is built from it unless you approve it.
              </p>
              {draftSpec ? (
                <>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={buildScope}
                      onChange={(event) => setBuildScope(event.target.checked)}
                    />
                    Then build it in this run, once I approve the brief
                  </label>
                  <p className="muted" style={{ fontSize: 12 }}>
                    A product run: after your approval the agent path plans, codes, tests and reviews
                    exactly the approved brief. Without this, you can still build it later from the
                    run’s page.
                  </p>
                </>
              ) : null}
            </>
          ) : (
            <>
              <div className="grid-2">
                <label>
                  Kind
                  <select value={kind} onChange={(event) => setKind(event.target.value)}>
                    {RUN_KINDS.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Project name <span className="hint">(optional)</span>
                  <input
                    value={projectName}
                    onChange={(event) => setProjectName(event.target.value)}
                  />
                </label>
              </div>
              <label style={{ marginTop: 14 }}>
                Stages (JSON)
                <textarea
                  value={stages}
                  onChange={(event) => setStages(event.target.value)}
                  rows={10}
                  spellCheck={false}
                  style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}
                />
              </label>
            </>
          )}

          {mode === 'task' ? (
            <details style={{ marginTop: 18 }}>
              <summary className="muted" style={{ cursor: 'pointer', fontSize: 13 }}>
                The task the agent path will be given
              </summary>
              <pre className="ops" style={{ whiteSpace: 'pre-wrap' }}>
                {composedTask()}
              </pre>
            </details>
          ) : null}

          {problem !== null ? (
            <p className="error" role="alert" style={{ marginTop: 14 }}>
              {problem}
            </p>
          ) : null}
          {create.isError ? <ErrorNote error={create.error} /> : null}
          <div className="row" style={{ marginTop: 20, justifyContent: 'flex-end' }}>
            <button type="submit" className="btn primary" disabled={create.isPending}>
              {create.isPending
                ? 'Starting…'
                : mode === 'research'
                  ? 'Continue to research →'
                  : 'Start run'}
            </button>
          </div>
        </form>

        <div className="stack">
          <section className="card">
            <h2>What happens next</h2>
            <ol className="numbered">
              <li>
                <span className="n">01</span> Research
              </li>
              <li>
                <span className="n">02</span> Plan specification
              </li>
              <li>
                <span className="n">03</span> Build and test
              </li>
              <li>
                <span className="n">04</span> Review and approve
              </li>
            </ol>
          </section>
          <section className="card">
            <h2>Safety controls</h2>
            <div className="stack">
              <span className="check-line">
                <span className="marker">●</span> Approval gates
              </span>
              <span className="check-line">
                <span className="marker">●</span> Budget limits
              </span>
              <span className="check-line">
                <span className="marker">●</span> Isolated sandbox
              </span>
            </div>
            <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
              <Pill tone="info">policy</Pill> Every side-effecting action is authorised; an
              irreversible one waits for you.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
