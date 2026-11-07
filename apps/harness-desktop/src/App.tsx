import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { Component, useEffect, useState } from 'react';
import type { ErrorInfo, ReactElement, ReactNode } from 'react';
import { HashRouter, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

import { CommandPalette } from './components/CommandPalette.js';
import { Icon } from './components/icons.js';
import type { IconName } from './components/icons.js';
import { ServicePopover } from './components/ServicePopover.js';
import { ErrorState, Skeleton, ToastProvider } from './components/ui.js';
import {
  useAlerts,
  useKillSwitches,
  usePendingApprovals,
  useServiceStatus,
} from './control/hooks.js';
import {
  CliProvider,
  useAppInfo,
  useRepo,
  useSaveSettings,
  useSettings,
  useThemeEffect,
} from './hooks.js';
import { About } from './screens/About.js';
import { Compose } from './screens/Compose.js';
import { Console } from './screens/Console.js';
import { AlertsPage } from './screens/control/Alerts.js';
import { ApprovalsPage } from './screens/control/Approvals.js';
import { ControlHome } from './screens/control/ControlHome.js';
import { ControlSettingsPage } from './screens/control/ControlSettings.js';
import { CostsPage } from './screens/control/Costs.js';
import { KillSwitchPage } from './screens/control/KillSwitch.js';
import { NewRun } from './screens/control/NewRun.js';
import { Orchestrator } from './screens/control/Orchestrator.js';
import { Projects } from './screens/control/Projects.js';
import { ReferencePage } from './screens/control/Reference.js';
import { RunDetail } from './screens/control/RunDetail.js';
import { Runs } from './screens/control/Runs.js';
import { Harness } from './screens/Harness.js';
import { Library } from './screens/Library.js';
import { Observability } from './screens/Observability.js';
import { Onboarding } from './screens/Onboarding.js';

interface NavEntry {
  to: string;
  label: string;
  icon: IconName;
  badge?: number;
}

const NAV_GROUPS: readonly { label: string; items: readonly NavEntry[] }[] = [
  {
    label: 'Control',
    items: [
      { to: '/', label: 'Overview', icon: 'grid' },
      { to: '/projects', label: 'Projects', icon: 'folder' },
      { to: '/runs', label: 'Runs', icon: 'play' },
      { to: '/costs', label: 'Costs', icon: 'database' },
    ],
  },
  {
    label: 'Governance',
    items: [
      { to: '/approvals', label: 'Approvals', icon: 'check' },
      { to: '/alerts', label: 'Alerts', icon: 'alert' },
      { to: '/kill-switch', label: 'Kill switch', icon: 'shield' },
    ],
  },
  {
    label: 'Orchestrator',
    items: [{ to: '/orchestrator', label: 'Orchestrator', icon: 'sparkles' }],
  },
  {
    label: 'Harness lab',
    items: [
      { to: '/harness', label: 'Components', icon: 'layers' },
      { to: '/compose', label: 'Compose', icon: 'wand' },
      { to: '/library', label: 'Library', icon: 'book' },
      { to: '/benchmark', label: 'Benchmark', icon: 'activity' },
      { to: '/console', label: 'Console', icon: 'terminal' },
    ],
  },
  {
    label: 'Help',
    items: [{ to: '/reference', label: 'Reference', icon: 'book' }],
  },
  {
    label: 'System',
    items: [{ to: '/settings', label: 'Control settings', icon: 'settings' }],
  },
];

const NAV = NAV_GROUPS.flatMap((group) => group.items);

function titleFor(path: string): string {
  if (path === '/runs/new') {
    return 'New run';
  }
  if (path.startsWith('/runs/')) {
    return 'Run';
  }
  const found = NAV.find((item) => (item.to === '/' ? path === '/' : path.startsWith(item.to)));
  if (found !== undefined) {
    return found.label;
  }
  if (path.startsWith('/about')) {
    return 'About';
  }
  if (path.startsWith('/onboarding')) {
    return 'Set up';
  }
  return 'BUILDASAAS';
}

function Sidebar(): ReactElement {
  const repo = useRepo();
  const info = useAppInfo();
  const approvals = usePendingApprovals();
  const alerts = useAlerts(true);
  const killSwitches = useKillSwitches();
  const engaged = killSwitches.data?.filter((entry) => entry.enabled).length ?? 0;
  const badges: Record<string, number | undefined> = {
    '/approvals': approvals.data?.length,
    '/alerts': alerts.data?.length,
    '/kill-switch': engaged,
  };
  return (
    <nav className="sidebar" aria-label="Sections">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <Icon name="command" size={20} />
        </span>
        <span>
          BUILDASAAS
          <small>{repo.data?.name ?? 'local control plane'}</small>
        </span>
      </div>
      <div className="nav-list">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="nav-group">
            <span className="nav-group-label">{group.label}</span>
            {group.items.map((item) => {
              const count = badges[item.to];
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  title={item.label}
                  end={item.to === '/'}
                  className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                >
                  <Icon name={item.icon} size={18} />
                  <span className="nav-label">{item.label}</span>
                  {count !== undefined && count > 0 ? (
                    <span className="nav-badge" aria-label={`${String(count)} waiting`}>
                      {count}
                    </span>
                  ) : null}
                </NavLink>
              );
            })}
          </div>
        ))}
      </div>
      <div className="sidebar-foot">
        <span className="local-note">
          <span className="dot ok" aria-hidden="true" />
          Local only · no telemetry
        </span>
        <div className="row space-between">
          <NavLink to="/about" className="nav-mini">
            About
          </NavLink>
          <span className="muted small">v{info.data?.version ?? '0.1.0'}</span>
        </div>
      </div>
    </nav>
  );
}

function Topbar({
  onOpenPalette,
}: {
  onOpenPalette: () => void;
}): ReactElement {
  const location = useLocation();
  const queryClient = useQueryClient();
  const settings = useSettings();
  const save = useSaveSettings();
  const status = useServiceStatus();
  const theme = settings.data?.theme ?? 'system';
  const next = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
  return (
    <header className="topbar">
      <div className="crumb">
        <span>BUILDASAAS</span>
        <Icon name="chevron-right" size={14} />
        <strong>{titleFor(location.pathname)}</strong>
      </div>
      <div className="topbar-actions">
        <ServicePopover status={status} />
        <button type="button" className="search-button" onClick={onOpenPalette}>
          <Icon name="search" size={16} />
          <span>Search or jump…</span>
          <kbd className="kbd">Ctrl K</kbd>
        </button>
        <button
          type="button"
          className="btn ghost icon"
          aria-label="Refresh all data"
          title="Refresh all data"
          onClick={() => {
            void queryClient.invalidateQueries();
          }}
        >
          <Icon name="refresh" size={17} />
        </button>
        <button
          type="button"
          className="btn ghost icon"
          aria-label={`Theme: ${theme}. Switch to ${next}`}
          title={`Theme: ${theme}. Switch to ${next}`}
          onClick={() => save.mutate({ theme: next })}
        >
          <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor'} size={17} />
        </button>
      </div>
    </header>
  );
}

function KillSwitchBanner(): ReactElement | null {
  const switches = useKillSwitches();
  const engaged = switches.data?.filter((entry) => entry.enabled) ?? [];
  if (engaged.length === 0) {
    return null;
  }
  const scopes = engaged
    .map((entry) => (entry.scope === 'global' ? 'global' : `${entry.scope} ${entry.scopeRef ?? ''}`.trim()))
    .join(', ');
  return (
    <div className="kill-banner" role="status">
      <Icon name="shield" size={16} />
      <span>
        Kill switch engaged ({scopes}). Runs are blocked until it is released.
      </span>
      <NavLink to="/kill-switch">Review the switch</NavLink>
    </div>
  );
}

function MainRoutes(): ReactElement {
  return (
    <Routes>
      <Route path="/" element={<ControlHome />} />
      <Route path="/projects" element={<Projects />} />
      <Route path="/runs" element={<Runs />} />
      <Route path="/runs/new" element={<NewRun />} />
      <Route path="/runs/:runId" element={<RunDetail />} />
      <Route path="/approvals" element={<ApprovalsPage />} />
      <Route path="/alerts" element={<AlertsPage />} />
      <Route path="/costs" element={<CostsPage />} />
      <Route path="/reference" element={<ReferencePage />} />
      <Route path="/orchestrator" element={<Orchestrator />} />
      <Route path="/kill-switch" element={<KillSwitchPage />} />
      <Route path="/settings" element={<ControlSettingsPage />} />
      <Route path="/harness" element={<Harness />} />
      <Route path="/compose" element={<Compose />} />
      <Route path="/library" element={<Library />} />
      <Route path="/benchmark" element={<Observability />} />
      <Route path="/console" element={<Console />} />
      <Route path="/about" element={<About />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function Shell(): ReactElement {
  const settings = useSettings();
  const location = useLocation();
  const navigate = useNavigate();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const queryClient = useQueryClient();
  useThemeEffect(settings.data);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r') {
        event.preventDefault();
        void queryClient.invalidateQueries();
      }
      if (event.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [queryClient]);

  if (settings.isPending) {
    return (
      <div className="boot">
        <Skeleton lines={5} label="Loading settings" />
      </div>
    );
  }
  if (settings.isError) {
    return (
      <div className="boot">
        <ErrorState
          title="Settings could not be loaded"
          message={settings.error instanceof Error ? settings.error.message : String(settings.error)}
          onRetry={() => {
            void settings.refetch();
          }}
        />
      </div>
    );
  }

  const onboarding =
    settings.data?.repoRoot === null || settings.data?.repoRoot === undefined || settings.data?.onboardingDone === false;
  if (onboarding && location.pathname !== '/about') {
    return (
      <>
        <Onboarding
          onDone={() => {
            void navigate('/');
          }}
        />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </>
    );
  }

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Sidebar />
      <div className="workspace">
        <Topbar onOpenPalette={() => setPaletteOpen(true)} />
        <KillSwitchBanner />
        <main id="main" className="content" tabIndex={-1}>
          <MainRoutes />
        </main>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // The renderer's error boundary is the last place a failure can be reported; never swallow it.
    console.error('Renderer error boundary', error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div className="boot">
          <ErrorState
            title="The interface hit an unexpected error"
            message={this.state.error.message}
            details={this.state.error.stack}
            onRetry={() => {
              this.setState({ error: null });
            }}
          />
        </div>
      );
    }
    return this.props.children;
  }
}

export function App(): ReactElement {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  return (
    <Boundary>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <CliProvider>
            <HashRouter>
              <Shell />
            </HashRouter>
          </CliProvider>
        </ToastProvider>
      </QueryClientProvider>
    </Boundary>
  );
}
