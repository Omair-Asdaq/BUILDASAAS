import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import { CreateRunBodySchema, RUN_KINDS } from '@buildasaas/contracts';

import { useClient } from '../api/context';
import { ErrorNote } from '../components';

const EXAMPLE_STAGES = JSON.stringify([{ key: 'plan', action: 'read', resource: 'repo' }], null, 2);

/**
 * A run as the engine takes it: a kind and an explicit list of stages. The form validates with the
 * same schema the API enforces, so a mistake is named here before anything is sent.
 */
export function NewRunPage(): ReactElement {
  const client = useClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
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

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    let parsedStages: unknown;
    try {
      parsedStages = JSON.parse(stages);
    } catch {
      setProblem('Stages must be valid JSON.');
      return;
    }
    const body = CreateRunBodySchema.safeParse({
      kind,
      stages: parsedStages,
      ...(productId.trim() === '' ? {} : { productId: productId.trim() }),
    });
    if (!body.success) {
      setProblem(body.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '));
      return;
    }
    setProblem(null);
    create.mutate(body.data);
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
          <textarea value={stages} onChange={(event) => setStages(event.target.value)} rows={10} spellCheck={false} />
        </label>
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
