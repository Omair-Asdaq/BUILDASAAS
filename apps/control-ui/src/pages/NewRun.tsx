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
import { ErrorNote } from '../components';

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

/**
 * Three ways to start a run. **Describe a task** is the agent path: the task becomes the plan → code →
 * test → review stages. **Research** is Phase 1: a goal, a market and the pages to read become the
 * scope → collect → normalize → score stages. **Advanced** is a run as the engine takes it — a kind and
 * an explicit list of stages. All validate with the schemas the API enforces, so a mistake is named here
 * before anything is sent.
 */
export function NewRunPage(): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('task');
  const [task, setTask] = useState('');
  const [goal, setGoal] = useState('');
  const [market, setMarket] = useState('');
  const [geography, setGeography] = useState('');
  const [sourceLines, setSourceLines] = useState('');
  const [draftSpec, setDraftSpec] = useState(false);
  const [buildScope, setBuildScope] = useState(false);
  const [kind, setKind] = useState<string>('build');
  const [productId, setProductId] = useState('');
  const [stages, setStages] = useState(EXAMPLE_STAGES);
  const [problem, setProblem] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (body: Parameters<typeof client.createRun>[0]) => client.createRun(body),
    onSuccess: async (runId) => {
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      void navigate(`/runs/${encodeURIComponent(runId)}`);
    },
  });

  const stagesFor = (): unknown => {
    if (mode === 'task') {
      const checked = AgentTaskSchema.safeParse(task);
      if (!checked.success) {
        setProblem('Describe the task in at least 10 characters (at most 20,000).');
        return undefined;
      }
      return agentPathStages(checked.data);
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
      ...(productId.trim() === '' ? {} : { productId: productId.trim() }),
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
      className={mode === value ? 'btn primary' : 'btn'}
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
          <h1>New run</h1>
          <p>Recorded first, then queued for a worker. It runs as you, the operator.</p>
        </div>
      </div>
      <form className="card stack" onSubmit={submit}>
        <div className="row" role="group" aria-label="How to start the run">
          {modeButton('task', 'Describe a task')}
          {modeButton('research', 'Research')}
          {modeButton('stages', 'Advanced: stages')}
        </div>
        {mode === 'task' ? (
          <>
            <label>
              Task
              <textarea
                value={task}
                onChange={(event) => setTask(event.target.value)}
                rows={8}
                placeholder={EXAMPLE_TASK}
              />
            </label>
            <p className="muted">
              The coder plans and writes it, the tests run in the sandbox, and an independent
              reviewer judges the change. A run that cannot converge within its revisions asks you
              in Approvals.
            </p>
            <label>
              Product id (optional)
              <input value={productId} onChange={(event) => setProductId(event.target.value)} />
            </label>
          </>
        ) : mode === 'research' ? (
          <>
            <label>
              Goal
              <input
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder="Find the biggest pains in small-business invoicing"
              />
            </label>
            <div className="grid-2">
              <label>
                Market
                <input
                  value={market}
                  onChange={(event) => setMarket(event.target.value)}
                  placeholder="invoicing software"
                />
              </label>
              <label>
                Geography (optional, comma-separated)
                <input value={geography} onChange={(event) => setGeography(event.target.value)} />
              </label>
            </div>
            <label>
              Sources (one per line)
              <textarea
                value={sourceLines}
                onChange={(event) => setSourceLines(event.target.value)}
                rows={6}
                spellCheck={false}
                placeholder={EXAMPLE_SOURCES}
              />
            </label>
            <p className="muted">
              Each page is read only if its robots.txt allows it, and the extractor keeps a piece of
              evidence only when it can quote the page word for word. Categories:{' '}
              {SOURCE_CATEGORIES.join(', ')}.
            </p>
            <label className="check">
              <input
                type="checkbox"
                checked={draftSpec}
                onChange={(event) => setDraftSpec(event.target.checked)}
              />
              Draft a build specification from the top problem, for my approval
            </label>
            <p className="muted">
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
                <p className="muted">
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
                Product id (optional)
                <input value={productId} onChange={(event) => setProductId(event.target.value)} />
              </label>
            </div>
            <label>
              Stages (JSON)
              <textarea
                value={stages}
                onChange={(event) => setStages(event.target.value)}
                rows={10}
                spellCheck={false}
              />
            </label>
          </>
        )}
        {problem !== null ? (
          <p className="error" role="alert">
            {problem}
          </p>
        ) : null}
        {create.isError ? <ErrorNote error={create.error} /> : null}
        <div className="row">
          <button type="submit" className="btn primary" disabled={create.isPending}>
            Start run
          </button>
        </div>
      </form>
    </>
  );
}
