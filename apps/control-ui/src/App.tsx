import { QueryCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { BrowserRouter, MemoryRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';

import { ApiError, HttpClient } from './api/client';
import type { ControlPlaneClient } from './api/client';
import { SessionProvider, useClient, useSession } from './api/context';
import { useEventStream } from './api/useEventStream';
import type { StreamState } from './api/useEventStream';
import { ApprovalsPage } from './pages/Approvals';
import { HomePage } from './pages/Home';
import { KnowledgePage } from './pages/Knowledge';
import { LoginPage } from './pages/Login';
import { NewBuildPage } from './pages/NewBuild';
import { ProjectsPage } from './pages/Projects';
import { RunDetailPage } from './pages/RunDetail';
import { RunsPage } from './pages/Runs';
import { SettingsPage } from './pages/Settings';
import { SystemPage } from './pages/System';

const STREAM_LABEL: Record<StreamState, string> = {
  connecting: 'connecting…',
  live: 'live updates',
  down: 'disconnected — data may be stale',
  unsupported: 'no live updates in this browser',
};

/** The seven destinations the mockups draw, with the glyph each one carries there. */
const NAV = [
  { to: '/', label: 'Home', glyph: '⌂' },
  { to: '/runs/new', label: 'New Build', glyph: '+' },
  { to: '/projects', label: 'Projects', glyph: '▣' },
  { to: '/approvals', label: 'Approvals', glyph: '⬡' },
  { to: '/knowledge', label: 'Knowledge', glyph: '▤' },
  { to: '/system', label: 'System Health', glyph: '⌁' },
  { to: '/settings', label: 'Settings', glyph: '⚙' },
] as const;

function NavItem({
  to,
  label,
  glyph,
  count,
}: {
  to: string;
  label: string;
  glyph: string;
  count?: number;
}): ReactElement {
  return (
    <NavLink
      to={to}
      end={to === '/'}
      className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
    >
      <span className="glyph" aria-hidden="true">
        {glyph}
      </span>
      <span className="label">{label}</span>
      {count !== undefined && count > 0 ? (
        <span className="badge" aria-label={`${count} waiting`}>
          {count}
        </span>
      ) : null}
    </NavLink>
  );
}

/**
 * The workspace shell: the 250px sidebar from the mockups, with the footer pill reading the measured
 * aggregate (`/api/system/health`) rather than assuming anything is operational. When the query has
 * not answered yet the pill says so instead of showing a green dot.
 */
function Shell({ children }: { children: ReactNode }): ReactElement {
  const client = useClient();
  const { signOut } = useSession();
  const stream = useEventStream(client);
  const approvals = useQuery({
    queryKey: ['approvals', 'pending'],
    queryFn: () => client.pendingApprovals(),
  });
  const health = useQuery({ queryKey: ['system', 'health'], queryFn: () => client.systemHealth() });
  const switches = useQuery({ queryKey: ['kill-switch'], queryFn: () => client.killSwitches() });
  const globalStop = (switches.data ?? []).find((record) => record.scope === 'global' && record.enabled);

  const statusTone = health.data === undefined ? 'idle' : health.data.ok ? 'ok' : 'danger';
  const statusText =
    health.data === undefined
      ? health.isError
        ? 'Status unavailable'
        : 'Checking…'
      : health.data.ok
        ? 'All operational'
        : globalStop !== undefined
          ? 'Kill switch engaged'
          : 'Needs attention';

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="main">
        <div className="brand">
          <span className="mark" aria-hidden="true">
            ⬡
          </span>
          <span className="brand-text">
            BUILDASAAS
            <small>WORKSPACE</small>
          </span>
        </div>
        <div className="sidebar-section">Workspace</div>
        {NAV.map((item) => (
          <NavItem
            key={item.to}
            to={item.to}
            label={item.label}
            glyph={item.glyph}
            {...(item.to === '/approvals' && approvals.data !== undefined
              ? { count: approvals.data.length }
              : {})}
          />
        ))}
        <div className="sidebar-foot">
          <span className="status-line">
            <span className={`dot ${statusTone === 'ok' ? 'live' : statusTone === 'danger' ? 'down' : ''}`} />
            {statusText}
          </span>
          <span className="subtle">Operator workspace</span>
          <span className="stream subtle" aria-live="polite">
            <span className={`dot ${stream === 'live' ? 'live' : stream === 'down' ? 'down' : ''}`} />
            {STREAM_LABEL[stream]}
          </span>
          <button type="button" className="btn small ghost" onClick={signOut}>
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
        <Route path="/" element={<HomePage />} />
        <Route path="/runs" element={<RunsPage />} />
        <Route path="/runs/new" element={<NewBuildPage />} />
        <Route path="/runs/:runId" element={<RunDetailPage />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/knowledge" element={<KnowledgePage />} />
        <Route path="/system" element={<SystemPage />} />
        <Route path="/settings" element={<SettingsPage />} />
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
