import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';

import type {
  Alert,
  Approval,
  DecisionBody,
  Event,
  GovernancePatterns,
  KillSwitch,
  Run,
  RunStatus,
  SetKillSwitchBody,
} from '@buildasaas/contracts';

import type {
  ChatConfirmRequest,
  ChatMessage,
  ChatSendRequest,
  ChatSessionSummary,
  ChatTurnResult,
  ControlCreateRunInput,
  ModelTestResult,
  Project,
  ProjectRun,
  PromotionResult,
  ReferenceEntry,
  RunArtifacts,
  SearchTestResult,
  SecretsStatus,
  ServiceLog,
  ServiceStatus,
} from '../../shared/ipc.js';
import { operatorMessage } from '../format.js';

export function useServiceStatus() {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  useEffect(() => {
    void window.harness.services.status().then(setStatus);
    return window.harness.services.onStatus(setStatus);
  }, []);
  return status;
}

export function useServiceLogs() {
  const [logs, setLogs] = useState<ServiceLog[]>([]);
  useEffect(() => {
    void window.harness.services.logs().then(setLogs);
    return window.harness.services.onLog((event) => {
      setLogs((current) => [...current, event].slice(-2_000));
    });
  }, []);
  const clear = async (): Promise<void> => {
    await window.harness.services.clearLogs();
    setLogs([]);
  };
  return { logs, clear };
}

export function useSecretsStatus() {
  return useQuery<SecretsStatus>({
    queryKey: ['secrets'],
    queryFn: () => window.harness.secrets.status(),
  });
}

export function useProjects() {
  return useQuery<Project[]>({
    queryKey: ['projects'],
    queryFn: () => window.harness.projects.list(),
  });
}

export function useProjectRuns(projectId: string | null) {
  return useQuery<ProjectRun[]>({
    queryKey: ['project-runs', projectId],
    queryFn: () => window.harness.projects.runs(projectId ?? ''),
    enabled: projectId !== null,
  });
}

export function useControlRuns(status?: RunStatus) {
  return useQuery<Run[]>({
    queryKey: ['control-runs', status ?? 'all'],
    queryFn: () => window.harness.control.listRuns(status === undefined ? {} : { status }),
    refetchInterval: 4_000,
  });
}

export function useRun(runId: string | null) {
  return useQuery<Run>({
    queryKey: ['control-run', runId],
    queryFn: () => window.harness.control.getRun(runId ?? ''),
    enabled: runId !== null,
    refetchInterval: 3_000,
  });
}

export function useRunEvents(runId: string | null) {
  return useQuery<Event[]>({
    queryKey: ['control-run-events', runId],
    queryFn: () => window.harness.control.events(runId ?? ''),
    enabled: runId !== null,
    refetchInterval: 3_000,
  });
}

export function useRunApprovals(runId: string | null) {
  return useQuery<Approval[]>({
    queryKey: ['control-run-approvals', runId],
    queryFn: () => window.harness.control.approvalsForRun(runId ?? ''),
    enabled: runId !== null,
    refetchInterval: 5_000,
  });
}

export function useRunArtifacts(projectId: string | null, runId: string | null) {
  return useQuery<RunArtifacts>({
    queryKey: ['run-artifacts', projectId, runId],
    queryFn: () => window.harness.artifacts.load(projectId ?? '', runId ?? ''),
    enabled: projectId !== null && runId !== null,
    refetchInterval: 5_000,
  });
}

export function usePendingApprovals() {
  return useQuery<Approval[]>({
    queryKey: ['pending-approvals'],
    queryFn: () => window.harness.control.pendingApprovals(),
    refetchInterval: 4_000,
  });
}

export function useAlerts(unackedOnly: boolean) {
  return useQuery<Alert[]>({
    queryKey: ['control-alerts', unackedOnly],
    queryFn: () => window.harness.control.alerts({ unacked: unackedOnly }),
    refetchInterval: 5_000,
  });
}

export function useKillSwitches() {
  return useQuery<KillSwitch[]>({
    queryKey: ['control-kill-switches'],
    queryFn: () => window.harness.control.killSwitches(),
    refetchInterval: 5_000,
  });
}

export function useGovernance() {
  return useQuery<GovernancePatterns>({
    queryKey: ['control-governance'],
    queryFn: () => window.harness.control.governance(),
  });
}

export function useReference() {
  return useQuery<ReferenceEntry[]>({
    queryKey: ['reference'],
    queryFn: () => window.harness.reference.list(),
    staleTime: 60_000,
  });
}

export function useCreateRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ControlCreateRunInput) => window.harness.control.createRun(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['control-runs'] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['project-runs'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });
}

export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; root: string; initGit: boolean }) =>
      window.harness.projects.create(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });
}

export function useSetActiveProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) => window.harness.projects.setActive(projectId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });
}

export function useProjectActions() {
  const queryClient = useQueryClient();
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    void queryClient.invalidateQueries({ queryKey: ['settings'] });
    void queryClient.invalidateQueries({ queryKey: ['project-runs'] });
  };
  const rename = useMutation({
    mutationFn: (input: { projectId: string; name: string }) =>
      window.harness.projects.rename(input.projectId, input.name),
    onSuccess: refresh,
  });
  const archive = useMutation({
    mutationFn: (projectId: string) => window.harness.projects.archive(projectId),
    onSuccess: refresh,
  });
  const unregister = useMutation({
    mutationFn: (projectId: string) => window.harness.projects.unregister(projectId),
    onSuccess: refresh,
  });
  return { rename, archive, unregister };
}

export function usePromoteRun() {
  const queryClient = useQueryClient();
  return useMutation<PromotionResult, Error, { projectId: string; runId: string; overwrite?: boolean }>({
    mutationFn: (input) =>
      window.harness.projects.promote(input.projectId, input.runId, input.overwrite === true),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-runs'] });
    },
  });
}

export function useDecideApproval() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; body: DecisionBody }) =>
      window.harness.control.decide(input.id, input.body),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['pending-approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['control-run-approvals'] });
      void queryClient.invalidateQueries({ queryKey: ['control-governance'] });
      void queryClient.invalidateQueries({ queryKey: ['control-runs'] });
    },
  });
}

export function useAckAlert() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (seq: number) => window.harness.control.ackAlert(seq),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['control-alerts'] });
    },
  });
}

export function useSetKillSwitch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SetKillSwitchBody) => window.harness.control.setKillSwitch(body),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['control-kill-switches'] });
    },
  });
}

export function useServiceActions() {
  const queryClient = useQueryClient();
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['services'] });
  };
  const start = useMutation({ mutationFn: () => window.harness.services.start(), onSuccess: refresh });
  const stop = useMutation({ mutationFn: () => window.harness.services.stop(), onSuccess: refresh });
  const restart = useMutation({ mutationFn: () => window.harness.services.restart(), onSuccess: refresh });
  const restartWorker = useMutation({
    mutationFn: () => window.harness.services.restartWorker(),
    onSuccess: refresh,
  });
  const stopWorker = useMutation({
    mutationFn: () => window.harness.services.stopWorker(),
    onSuccess: refresh,
  });
  const stopContainers = useMutation({
    mutationFn: () => window.harness.services.stopContainers(),
    onSuccess: refresh,
  });
  const rebuildBackend = useMutation({
    mutationFn: () => window.harness.services.rebuildBackend(),
    onSuccess: refresh,
  });
  const startDocker = useMutation({
    mutationFn: () => window.harness.services.startDocker(),
    onSuccess: refresh,
  });
  const openDocker = useMutation({ mutationFn: () => window.harness.services.openDockerDashboard() });
  const openCompose = useMutation({ mutationFn: () => window.harness.services.openComposeFile() });
  const busy =
    start.isPending ||
    stop.isPending ||
    restart.isPending ||
    restartWorker.isPending ||
    stopWorker.isPending ||
    stopContainers.isPending ||
    rebuildBackend.isPending ||
    startDocker.isPending;
  return {
    start,
    stop,
    restart,
    restartWorker,
    stopWorker,
    stopContainers,
    rebuildBackend,
    startDocker,
    openDocker,
    openCompose,
    busy,
  };
}

export function useTestModelRoute() {
  return useMutation<ModelTestResult, Error, 'model' | 'reviewModel'>({
    mutationFn: (slot) => window.harness.models.test(slot),
  });
}

/** One search through the provider configured in Settings; works for DuckDuckGo with no key. */
export function useTestSearch() {
  return useMutation<SearchTestResult, Error, void>({
    mutationFn: () => window.harness.research.testSearch(),
  });
}

export function useRotateApiToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => window.harness.secrets.rotateApiToken(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['secrets'] });
    },
  });
}

export function useSaveSecrets() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: Parameters<typeof window.harness.secrets.set>[0]; value: string }) =>
      window.harness.secrets.set(input.name, input.value),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['secrets'] });
    },
  });
}

export function useClearSecret() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: Parameters<typeof window.harness.secrets.clear>[0]) =>
      window.harness.secrets.clear(name),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['secrets'] });
    },
  });
}

export function useChat() {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pending, setPending] = useState<ChatTurnResult['pending']>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ChatTurnResult['status']>('idle');
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);

  const apply = useCallback((result: ChatTurnResult): void => {
    setConversationId(result.conversationId);
    setMessages(result.messages);
    setPending(result.pending);
    setError(result.error);
    setBusy(result.busy === true);
    setStatus(result.status ?? 'idle');
  }, []);

  const refreshSessions = useCallback(async (): Promise<void> => {
    try {
      setSessions(await window.harness.chat.sessions());
    } catch {
      // A session list that cannot be read is not a chat failure; the transcript still stands.
    }
  }, []);

  const refresh = useCallback(
    async (id?: string): Promise<void> => {
      try {
        const history = await window.harness.chat.history(id);
        apply(history);
        if (history.error !== null) {
          setError(history.error);
        }
      } catch (caught) {
        setError(operatorMessage(caught));
      }
    },
    [apply],
  );

  useEffect(() => {
    let active = true;
    void window.harness.chat
      .history()
      .then((history) => {
        if (!active) return;
        apply(history);
      })
      .catch((caught: unknown) => {
        if (active) setError(operatorMessage(caught));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    void refreshSessions();
    return () => {
      active = false;
    };
  }, [apply, refreshSessions]);

  const send = useMutation({
    mutationFn: (request: ChatSendRequest) => window.harness.chat.send(request),
    onSuccess: (result) => {
      apply(result);
      void refreshSessions();
    },
    onError: (caught) => {
      // A failed send never leaves the transcript to a stale local guess: main owns the history.
      setError(operatorMessage(caught));
      void refresh();
    },
  });

  const confirm = useMutation({
    mutationFn: (request: ChatConfirmRequest) => window.harness.chat.confirm(request),
    onSuccess: (result) => {
      apply(result);
      void refreshSessions();
    },
    onError: (caught) => {
      setError(operatorMessage(caught));
      void refresh();
    },
  });

  const cancel = useMutation({
    mutationFn: (id: string) => window.harness.chat.cancel({ conversationId: id }),
    onSuccess: (result) => {
      apply(result);
      // The turn records its own failure when the abort lands; ask main for the settled history.
      setTimeout(() => {
        void refresh(result.conversationId);
      }, 250);
    },
    onError: (caught) => setError(operatorMessage(caught)),
  });

  const reset = useMutation({
    mutationFn: (id?: string) => window.harness.chat.reset(id ?? conversationId ?? undefined),
    onSuccess: (result) => {
      apply(result);
      setError(null);
      void refreshSessions();
    },
    onError: (caught) => setError(operatorMessage(caught)),
  });

  const openSession = useMutation({
    mutationFn: (id: string) => window.harness.chat.openSession(id),
    onSuccess: (result) => {
      apply(result);
      setError(null);
    },
    onError: (caught) => setError(operatorMessage(caught)),
  });

  const renameSession = useMutation({
    mutationFn: (input: { id: string; title: string }) =>
      window.harness.chat.renameSession(input.id, input.title),
    onSuccess: (next) => setSessions(next),
    onError: (caught) => setError(operatorMessage(caught)),
  });

  const removeSession = useMutation({
    mutationFn: (id: string) => window.harness.chat.removeSession(id),
    onSuccess: async (next) => {
      setSessions(next);
      await refresh();
    },
    onError: (caught) => setError(operatorMessage(caught)),
  });

  return {
    conversationId,
    messages,
    pending,
    error,
    loading,
    busy,
    status,
    sessions,
    refreshSessions,
    send,
    confirm,
    cancel,
    reset,
    openSession,
    renameSession,
    removeSession,
  };
}
