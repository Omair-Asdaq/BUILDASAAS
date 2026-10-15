import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { HttpClient } from './client';
import type { ControlPlaneClient } from './client';

const TOKEN_KEY = 'buildasaas.apiToken';

const httpClient = (token: string): ControlPlaneClient => new HttpClient(token);

/** Storage can throw (private mode, blocked site data); the token then lives for this tab only. */
function readToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  try {
    if (token === null) {
      window.localStorage.removeItem(TOKEN_KEY);
    } else {
      window.localStorage.setItem(TOKEN_KEY, token);
    }
  } catch {
    // Kept in memory only.
  }
}

interface Session {
  client: ControlPlaneClient | null;
  signIn: (token: string) => void;
  signOut: () => void;
}

const SessionContext = createContext<Session | null>(null);

/**
 * Holds the operator's token and the client built from it. `makeClient` is injectable so tests render
 * every screen against a fake without a network.
 */
export function SessionProvider(props: {
  children: ReactNode;
  makeClient?: (token: string) => ControlPlaneClient;
  initialToken?: string | null;
}): ReactElement {
  const makeClient = props.makeClient ?? httpClient;
  const [token, setToken] = useState<string | null>(() =>
    props.initialToken === undefined ? readToken() : props.initialToken,
  );
  const signIn = useCallback((next: string) => {
    writeToken(next);
    setToken(next);
  }, []);
  const signOut = useCallback(() => {
    writeToken(null);
    setToken(null);
  }, []);
  const client = useMemo(() => (token === null ? null : makeClient(token)), [token, makeClient]);
  const value = useMemo(() => ({ client, signIn, signOut }), [client, signIn, signOut]);
  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (session === null) {
    throw new Error('useSession outside SessionProvider');
  }
  return session;
}

/** The client, for screens that only render once signed in. */
export function useClient(): ControlPlaneClient {
  const { client } = useSession();
  if (client === null) {
    throw new Error('useClient before sign-in');
  }
  return client;
}
