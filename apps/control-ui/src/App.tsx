import { QueryCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { BrowserRouter, MemoryRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';

import { ApiError, HttpClient } from './api/client';
import type { ControlPlaneClient } from './api/client';
import { SessionProvider, useClient, useSession } from './api/context';
import { useEventStream } from './api/useEventStream';
import type { StreamState } from './api/useEventStream';
import { AlertsPage } from './pages/Alerts';
import { ApprovalsPage } from './pages/Approvals';
import { KillSwitchPage } from './pages/KillSwitch';
import { LoginPage } from './pages/Login';
import { NewRunPage } from './pages/NewRun';
import { RunDetailPage } from './pages/RunDetail';
import { RunsPage } from './pages/Runs';

const STREAM_LABEL: Record<StreamState, string> = {
  connecting: 'connecting…',
  live: 'live',
  down: 'live updates unavailable — checking periodically',
  unsupported: 'live updates unsupported — checking periodically',
};

function NavItem({ to, label, count }: { to: string; label: string; count?: number }): ReactElement {
  return (
    <NavLink to={to} end={to === '/'} className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}>
      <span>{label}</span>
      {count !== undefined && count > 0 ? (
        <span className="badge" aria-label={`${count} waiting`}>
          {count}
        </span>
      ) : null}
    </NavLink>
  );
}

function Shell({ children }: { children: ReactNode }): ReactElement {
  const client = useClient();
  const { signOut } = useSession();
  const stream = useEventStream(client);
  const approvals = useQuery({ queryKey: ['approvals', 'pending'], queryFn: () => client.pendingApprovals() });
  const alerts = useQuery({ queryKey: ['alerts', 'unacked'], queryFn: () => client.alerts({ unacked: true }) });
  const switches = useQuery({ queryKey: ['kill-switch'], queryFn: () => client.killSwitches() });
  const globalStop = (switches.data ?? []).find((record) => record.scope === 'global' && record.enabled);

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="main">
        <div className="brand">
          SaaS Builder
          <small>control plane</small>
        </div>
        <NavItem to="/" label="Runs" />
        <NavItem to="/runs/new" label="New run" />
        <NavItem to="/approvals" label="Approvals" {...(approvals.data ? { count: approvals.data.length } : {})} />
        <NavItem to="/alerts" label="Alerts" {...(alerts.data ? { count: alerts.data.length } : {})} />
        <NavItem to="/kill-switch" label="Kill switch" />
        <div className="sidebar-foot">
          <span className="stream" aria-live="polite">
            <span className={`dot ${stream === 'live' ? 'live' : stream === 'down' ? 'down' : ''}`} />
            {STREAM_LABEL[stream]}
          </span>
          <button type="button" className="btn" onClick={signOut}>
            Sign out
          </button>
        </div>
      </nav>
      <main className="main">
        {globalStop !== undefined ? (
          <div className="banner danger" role="status">
            Global kill switch engaged — {globalStop.reason}. The engine will not start new work.
          </div>
        ) : null}
        {children}
      </main>
    </div>
  );
}

function Screens({ probe }: { probe: (token: string) => ControlPlaneClient }): ReactElement {
  const { client } = useSession();
  if (client === null) {
    return <LoginPage probe={probe} />;
  }
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<RunsPage />} />
        <Route path="/runs/new" element={<NewRunPage />} />
        <Route path="/runs/:runId" element={<RunDetailPage />} />
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/alerts" element={<AlertsPage />} />
        <Route path="/kill-switch" element={<KillSwitchPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}

/** A refused token signs the operator out instead of leaving every screen showing 401s. */
function SignOutOnUnauthorized({ queryClient }: { queryClient: QueryClient }): null {
  const { signOut } = useSession();
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        const error: unknown = event.query.state.error;
        if (error instanceof ApiError && error.status === 401) {
          signOut();
        }
      }),
    [queryClient, signOut],
  );
  return null;
}

const httpClient = (token: string): ControlPlaneClient => new HttpClient(token);

export interface AppProps {
  makeClient?: (token: string) => ControlPlaneClient;
  /** Tests start signed in and at a path; the browser reads both from storage and the URL. */
  initialToken?: string | null;
  initialPath?: string;
}

export function App(props: AppProps = {}): ReactElement {
  const makeClient = props.makeClient ?? httpClient;
  const [queryClient] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache(),
        defaultOptions: {
          queries: {
            // Never retry a refusal: a 4xx will not change by asking again.
            retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );
  const screens = <Screens probe={makeClient} />;
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider makeClient={makeClient} {...(props.initialToken === undefined ? {} : { initialToken: props.initialToken })}>
        <SignOutOnUnauthorized queryClient={queryClient} />
        {props.initialPath === undefined ? (
          <BrowserRouter>{screens}</BrowserRouter>
        ) : (
          <MemoryRouter initialEntries={[props.initialPath]}>{screens}</MemoryRouter>
        )}
      </SessionProvider>
    </QueryClientProvider>
  );
}
