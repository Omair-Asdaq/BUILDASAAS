import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import {
  AgentTaskSchema,
  CreateRunBodySchema,
  RUN_KINDS,
  agentPathStages,
} from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote } from '../components';

const EXAMPLE_STAGES = JSON.stringify([{ key: 'plan', action: 'read', resource: 'repo' }], null, 2);

const EXAMPLE_TASK =
  'Create slugify.js exporting slugify(text) (ES module, no dependencies) that lowercases text, ' +
  'turns runs of spaces/punctuation into single hyphens and trims hyphens from both ends. ' +
  'Add slugify.test.js using node:test with at least 4 cases, and a package.json with "type":"module".';

type Mode = 'task' | 'stages';

/**
 * Two ways to start a run. **Describe a task** is the agent path: the task becomes the plan → code →
 * test → review stages, each carrying it as the spec. **Advanced** is a run as the engine takes it — a
 * kind and an explicit list of stages. Both validate with the schemas the API enforces, so a mistake is
 * named here before anything is sent.
 */
export function NewRunPage(): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('task');
  const [task, setTask] = useState('');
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
      kind: mode === 'task' ? 'build' : kind,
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
          <button
            type="button"
            className={mode === 'task' ? 'btn primary' : 'btn'}
            aria-pressed={mode === 'task'}
            onClick={() => switchTo('task')}
          >
            Describe a task
          </button>
          <button
            type="button"
            className={mode === 'stages' ? 'btn primary' : 'btn'}
            aria-pressed={mode === 'stages'}
            onClick={() => switchTo('stages')}
          >
            Advanced: stages
          </button>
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
