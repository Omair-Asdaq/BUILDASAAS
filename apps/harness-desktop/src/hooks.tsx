import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';

import type {
  AppInfo,
  CliEvent,
  CliExit,
  CliRunInfo,
  CliRunRequest,
  RunIndexEntry,
  Settings,
} from '../shared/ipc.js';

export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => window.harness.settings.get(),
    staleTime: Infinity,
  });
}

export function useSaveSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Settings>) => window.harness.settings.save(patch),
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data);
      void queryClient.invalidateQueries();
    },
  });
}

export function useRepo() {
  const settings = useSettings();
  const root = settings.data?.repoRoot ?? null;
  return useQuery({
    queryKey: ['repo', root],
    queryFn: () => window.harness.repo.validate(root ?? ''),
    enabled: root !== null,
    retry: false,
  });
}

export function useHarness(dir: string | null) {
  return useQuery({
    queryKey: ['harness', dir],
    queryFn: () => window.harness.harness.load(dir ?? ''),
    enabled: dir !== null,
    retry: false,
  });
}

export function useRuns(resultsDir: string | null | undefined) {
  const settings = useSettings();
  const root = settings.data?.repoRoot ?? null;
  return useQuery({
    queryKey: ['runs', root, resultsDir ?? null],
    queryFn: () => window.harness.runs.list(resultsDir ?? undefined),
    enabled: root !== null,
    retry: false,
  });
}

export function useRunDetail(entry: RunIndexEntry | null) {
  return useQuery({
    queryKey: ['run', entry?.resultsPath, entry?.summaryPath],
    queryFn: () =>
      window.harness.runs.detail(entry?.resultsPath ?? null, entry?.summaryPath ?? undefined),
    enabled:
      entry !== null &&
      (entry.resultsPath !== null || entry.summaryPath !== null),
    retry: false,
  });
}

export function useAppInfo() {
  return useQuery<AppInfo>({
    queryKey: ['app-info'],
    queryFn: () => window.harness.app.info(),
    staleTime: Infinity,
  });
}

/** Apply the resolved theme and reduced-motion preference to the document root. */
export function useThemeEffect(settings: Settings | undefined): void {
  const preference = settings?.theme ?? 'system';
  const reduceMotion = settings?.reduceMotion === true;
  useEffect(() => {
    const root = document.documentElement;
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null;
    const apply = (): void => {
      root.dataset.theme =
        preference === 'system' ? (media?.matches === true ? 'dark' : 'light') : preference;
      root.dataset.themePreference = preference;
      root.dataset.reduceMotion = reduceMotion ? 'true' : 'false';
    };
    apply();
    if (preference !== 'system' || media === null) {
      return undefined;
    }
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [preference, reduceMotion]);
}

export interface CliHistoryEntry {
  info: CliRunInfo;
  exit: CliExit | null;
  status: 'running' | 'done' | 'error';
}

interface CliApi {
  active: CliRunInfo | null;
  events: readonly CliEvent[];
  exit: CliExit | null;
  error: string | null;
  starting: boolean;
  history: readonly CliHistoryEntry[];
  start: (request: CliRunRequest) => Promise<CliRunInfo>;
  stop: () => Promise<void>;
  clear: () => void;
}

const CliContext = createContext<CliApi | null>(null);

export function useCli(): CliApi {
  const value = useContext(CliContext);
  if (value === null) {
    throw new Error('useCli must be used inside CliProvider');
  }
  return value;
}

export function CliProvider({ children }: { children: ReactNode }): ReactElement {
  const [active, setActive] = useState<CliRunInfo | null>(null);
  const [events, setEvents] = useState<CliEvent[]>([]);
  const [exit, setExit] = useState<CliExit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [history, setHistory] = useState<CliHistoryEntry[]>([]);
  const activeId = useRef<string | null>(null);

  useEffect(() => {
    const offEvent = window.harness.cli.onEvent((event) => {
      if (event.id === activeId.current) {
        setEvents((current) => [...current, event].slice(-4000));
      }
    });
    const offExit = window.harness.cli.onExit((event) => {
      if (event.id !== activeId.current) {
        return;
      }
      activeId.current = null;
      setExit(event);
      setActive(null);
      setHistory((current) =>
        current.map((entry) =>
          entry.info.id === event.id
            ? { ...entry, exit: event, status: event.code === 0 ? 'done' : 'error' }
            : entry,
        ),
      );
    });
    return () => {
      offEvent();
      offExit();
    };
  }, []);

  const start = useCallback(
    async (request: CliRunRequest): Promise<CliRunInfo> => {
      if (activeId.current !== null) {
        throw new Error('a command is already running; stop it first');
      }
      setStarting(true);
      setError(null);
      try {
        const info = await window.harness.cli.run(request);
        activeId.current = info.id;
        setActive(info);
        setEvents([]);
        setExit(null);
        const entry: CliHistoryEntry = { info, exit: null, status: 'running' };
        setHistory((current) =>
          [entry, ...current.filter((item) => item.info.id !== info.id)].slice(0, 20),
        );
        return info;
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        throw caught;
      } finally {
        setStarting(false);
      }
    },
    [],
  );

  const stop = useCallback(async (): Promise<void> => {
    if (activeId.current !== null) {
      await window.harness.cli.stop(activeId.current);
    }
  }, []);

  const clear = useCallback((): void => {
    setEvents([]);
    setExit(null);
  }, []);

  const value = useMemo(
    () => ({ active, events, exit, error, starting, history, start, stop, clear }),
    [active, events, exit, error, starting, history, start, stop, clear],
  );
  return <CliContext.Provider value={value}>{children}</CliContext.Provider>;
}
