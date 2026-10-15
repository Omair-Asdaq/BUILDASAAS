import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';

import { ApiError } from '../api/client';
import type { ControlPlaneClient } from '../api/client';
import { useSession } from '../api/context';

/**
 * Sign-in is the API token. It is checked against the API before it is kept, so a wrong token is
 * named here instead of surfacing as a wall of 401s.
 */
export function LoginPage({ probe }: { probe: (token: string) => ControlPlaneClient }): ReactElement {
  const { signIn } = useSession();
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setChecking(true);
    setProblem(null);
    try {
      await probe(token.trim()).listRuns();
      signIn(token.trim());
    } catch (error) {
      setProblem(
        error instanceof ApiError && error.status === 401
          ? 'That token was refused.'
          : error instanceof Error
            ? error.message
            : 'Could not reach the API.',
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="login">
      <form className="card stack" onSubmit={(event) => void submit(event)}>
        <div>
          <h1>Control plane</h1>
          <p className="muted">Autonomous SaaS Builder — sign in with the API token (API_TOKEN).</p>
        </div>
        <label>
          API token
          <input
            type="password"
            autoComplete="current-password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        {problem !== null ? (
          <p className="error" role="alert">
            {problem}
          </p>
        ) : null}
        <button type="submit" className="btn primary" disabled={checking || token.trim() === ''}>
          {checking ? 'Checking…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
