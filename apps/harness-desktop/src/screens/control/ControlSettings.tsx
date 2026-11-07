import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';

import { DEFAULT_CONTROL_SETTINGS } from '../../../shared/ipc.js';
import type {
  ControlSettings,
  DockerPhase,
  ModelInfo,
  ModelTestResult,
  ProviderConfig,
  SecretName,
  ServicePhase,
  Settings,
  Theme,
} from '../../../shared/ipc.js';
import {
  Button,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  KeyValue,
  Page,
  Section,
  Select,
  Skeleton,
  Stat,
  Tabs,
  Textarea,
  cx,
  useToast,
} from '../../components/ui.js';
import {
  useClearSecret,
  useRotateApiToken,
  useSaveSecrets,
  useSecretsStatus,
  useTestSearch,
  useProjects,
  useServiceActions,
  useServiceLogs,
  useServiceStatus,
} from '../../control/hooks.js';
import { fmtMs, fmtUsd, shortPath } from '../../format.js';
import { useSaveSettings, useSettings } from '../../hooks.js';
import { validateWorkerSettings } from '../../../shared/control-validation.js';
import { BudgetFields, ProviderPriceFields, validateCosts } from './control-cost-fields.js';
import type { ProviderSlot } from './control-cost-fields.js';
import {
  ConfirmDialog,
  LineListField,
  NumberField,
  Toggle,
  errorMessage,
  fmtWhen,
} from './control-kit.js';

type TabId = 'services' | 'providers' | 'agent' | 'research' | 'costs' | 'policy' | 'harness';
type ServiceActions = ReturnType<typeof useServiceActions>;
type CommandKey = 'checks' | 'acceptance' | 'install';

interface CommandText {
  checks: string;
  acceptance: string;
  install: string;
}

interface TabProps {
  control: ControlSettings;
  onControl: (next: ControlSettings) => void;
  errors: Record<string, string>;
  onNumberIssue: (key: string, message: string | null) => void;
}

const COMMAND_CODE_BASE_URL = 'https://api.commandcode.ai/provider';

const TABS: readonly { id: TabId; label: string }[] = [
  { id: 'services', label: 'Services' },
  { id: 'providers', label: 'Providers & keys' },
  { id: 'agent', label: 'Agent path' },
  { id: 'research', label: 'Research sources' },
  { id: 'costs', label: 'Costs' },
  { id: 'policy', label: 'Policy' },
  { id: 'harness', label: 'Harness' },
];

const PROVIDER_SLOTS: readonly { slot: ProviderSlot; label: string; description: string }[] = [
  {
    slot: 'model',
    label: 'Model provider',
    description: 'The model the agent path calls for its work.',
  },
  {
    slot: 'reviewModel',
    label: 'Review provider',
    description: 'The model the review path calls to judge a run. It may be the same provider.',
  },
];

const PROVIDER_KEYS: readonly { name: SecretName; label: string }[] = [
  { name: 'modelApiKey', label: 'Model API key' },
  { name: 'reviewModelApiKey', label: 'Review model API key' },
  { name: 'anthropicApiKey', label: 'Anthropic key' },
  { name: 'openaiApiKey', label: 'OpenAI key' },
  { name: 'googleApiKey', label: 'Google key' },
  { name: 'searchApiKey', label: 'Search API key (optional; Brave or Tavily)' },
];

const POLICY_ACTIONS: readonly { action: string; description: string }[] = [
  { action: 'read', description: 'Read files in the run’s workspace.' },
  { action: 'write', description: 'Create or change files in the workspace.' },
  { action: 'generate', description: 'Ask a model to generate code or text.' },
  { action: 'sandbox_exec', description: 'Run a command inside the sandbox container.' },
  { action: 'web_fetch', description: 'Fetch a URL from the agent path, and read a research source.' },
  { action: 'web_search', description: 'Search the web for research sources (DuckDuckGo or a search API).' },
  { action: 'egress', description: 'Open a connection to a host outside the sandbox.' },
];

// ---------------------------------------------------------------------------------------------
// Command lists (agent checks, acceptance checks, install commands)
// ---------------------------------------------------------------------------------------------

const QUOTE_NEEDED = /[\s"'\\]/;

export function formatCommand(command: readonly string[]): string {
  return command.map((token) => (token === '' || QUOTE_NEEDED.test(token) ? JSON.stringify(token) : token)).join(' ');
}

function formatCommands(commands: readonly (readonly string[])[]): string {
  return commands.map(formatCommand).join('\n');
}

interface ParsedCommands {
  commands: string[][] | null;
  error: string | null;
}

interface ParsedJson {
  value: unknown;
  error: string | null;
}

function parseJson(text: string): ParsedJson {
  try {
    const value: unknown = JSON.parse(text);
    return { value, error: null };
  } catch (caught) {
    return { value: null, error: errorMessage(caught) };
  }
}

function asCommandRow(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const items: unknown[] = value;
  const row: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') {
      return null;
    }
    row.push(item);
  }
  return row.length === 0 ? null : row;
}

function asCommandRows(value: unknown): string[][] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const items: unknown[] = value;
  const rows: string[][] = [];
  for (const item of items) {
    const row = asCommandRow(item);
    if (row === null) {
      return null;
    }
    rows.push(row);
  }
  return rows;
}

/** Splits one line into arguments, keeping quoted runs together. */
function tokenize(line: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  let started = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === undefined) break;
    if (quote !== null) {
      if (quote === '"' && char === '\\') {
        const next = line[index + 1];
        if (next === undefined) throw new Error('Incomplete escape in quoted argument.');
        if (next === 'u') {
          const escape = line.slice(index, index + 6);
          current += JSON.parse(`"${escape}"`) as string;
          index += 5;
        } else {
          current += JSON.parse(`"\\${next}"`) as string;
          index += 1;
        }
        continue;
      }
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === ' ' || char === '\t') {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (quote !== null) throw new Error('Close the quoted argument before saving.');
  if (started) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * Reads a command list the operator wrote. Both shapes are accepted: one command per line (quoted
 * arguments are kept together) or one JSON list of string lists. An empty list reads as `null`.
 */
export function parseCommandLines(text: string): ParsedCommands {
  const whole = text.trim();
  if (whole === '') {
    return { commands: null, error: null };
  }
  if (whole.startsWith('[')) {
    const parsed = parseJson(whole);
    if (parsed.error === null) {
      const rows = asCommandRows(parsed.value);
      if (rows !== null) {
        return { commands: rows, error: null };
      }
    }
  }
  const lines = whole
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const commands: string[][] = [];
  for (const line of lines) {
    if (line.startsWith('[')) {
      const parsed = parseJson(line);
      if (parsed.error !== null) {
        return { commands: null, error: `“${line}” is not valid JSON: ${parsed.error}` };
      }
      const row = asCommandRow(parsed.value);
      if (row === null) {
        return { commands: null, error: `“${line}” must be a list of non-empty strings.` };
      }
      commands.push(row);
      continue;
    }
    let tokens: string[];
    try { tokens = tokenize(line); } catch (error) {
      return { commands: null, error: errorMessage(error) };
    }
    if (tokens.length > 0) {
      commands.push(tokens);
    }
  }
  return { commands: commands.length === 0 ? null : commands, error: null };
}

function commandTextOf(control: ControlSettings): CommandText {
  return {
    checks: formatCommands(control.agentChecks),
    acceptance: control.agentAcceptance === null ? '' : formatCommands(control.agentAcceptance),
    install: control.agentInstall === null ? '' : formatCommand(control.agentInstall),
  };
}

function applyCommandText(
  control: ControlSettings,
  key: CommandKey,
  text: string,
): { control: ControlSettings; error: string | null } {
  const parsed = parseCommandLines(text);
  if (parsed.error !== null) {
    return { control, error: parsed.error };
  }
  if (key === 'checks') {
    if (parsed.commands === null) {
      return {
        control,
        error: 'At least one check command is required — a run with no checks proves nothing.',
      };
    }
    return { control: { ...control, agentChecks: parsed.commands }, error: null };
  }
  if (key === 'acceptance') {
    return { control: { ...control, agentAcceptance: parsed.commands }, error: null };
  }
  if (parsed.commands !== null && parsed.commands.length > 1) {
    return {
      control,
      error: 'The install step is a single command: put every argument on one line.',
    };
  }
  return { control: { ...control, agentInstall: parsed.commands?.[0] ?? null }, error: null };
}

// ---------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------

function validateSettings(form: Settings): Record<string, string> {
  const control = form.control;
  const errors = validateCosts(control);
  if (control.apiHost.trim() === '') {
    errors['apiHost'] = 'The API host is required.';
  }
  if (!Number.isInteger(control.apiPort) || control.apiPort < 1 || control.apiPort > 65_535) {
    errors['apiPort'] = 'The API port must be a whole number from 1 to 65535.';
  }
  if (!/^postgres(ql)?:\/\//.test(control.databaseUrl)) {
    errors['databaseUrl'] = 'Use a postgres:// or postgresql:// URL.';
  }
  if (!/^rediss?:\/\//.test(control.redisUrl)) {
    errors['redisUrl'] = 'Use a redis:// or rediss:// URL.';
  }
  if (control.agentImage.trim() === '') {
    errors['agentImage'] = 'A container image is required.';
  }
  if (control.agentChecks.length === 0) {
    errors['agentChecks'] = 'At least one check command is required.';
  }
  if (control.agentAcceptance !== null && control.agentAcceptance.length === 0) {
    errors['agentAcceptance'] = 'Add a command or leave the field empty for no acceptance checks.';
  }
  if (!Number.isInteger(control.maxRevisions) || control.maxRevisions < 1) {
    errors['maxRevisions'] = 'Max revisions must be a whole number of at least 1.';
  }
  if (!Number.isInteger(control.maxTokens) || control.maxTokens < 1) {
    errors['maxTokens'] = 'Max tokens must be a whole number of at least 1.';
  }
  return errors;
}

function phaseTone(phase: ServicePhase): 'ok' | 'warn' | 'danger' | 'neutral' {
  switch (phase) {
    case 'running':
      return 'ok';
    case 'starting':
      return 'warn';
    case 'error':
      return 'danger';
    case 'stopped':
      return 'neutral';
  }
}

function dockerTone(phase: DockerPhase): 'ok' | 'warn' | 'danger' | 'neutral' {
  switch (phase) {
    case 'available':
      return 'ok';
    case 'missing':
      return 'warn';
    case 'error':
      return 'danger';
    case 'unknown':
      return 'neutral';
  }
}

// ---------------------------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------------------------

function ServicesTab({
  control,
  onControl,
  errors,
  onNumberIssue,
  services,
  repoRoot,
}: TabProps & { services: ServiceActions; repoRoot: string | null }): ReactElement {
  const status = useServiceStatus();
  const projects = useProjects();
  const secrets = useSecretsStatus();
  const { logs, clear } = useServiceLogs();
  const activeProject =
    projects.data?.find((project) => project.id === control.activeProjectId) ?? null;
  const configuredApiUrl = `http://${control.apiHost}:${String(control.apiPort)}`;
  const { notify } = useToast();
  const [follow, setFollow] = useState(true);
  const [logSource, setLogSource] = useState<'all' | 'docker' | 'api' | 'worker' | 'app'>('all');
  const [confirm, setConfirm] = useState<'stop' | 'restart' | 'worker' | 'stop-worker' | 'containers' | 'token' | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const visible = logSource === 'all' ? logs : logs.filter((line) => line.source === logSource);
  const hasModelKey =
    secrets.data?.modelApiKey === true ||
    (control.model.provider === 'openai' && secrets.data?.openaiApiKey === true) ||
    (control.model.provider === 'anthropic' && secrets.data?.anthropicApiKey === true) ||
    (control.model.provider === 'google' && secrets.data?.googleApiKey === true);
  const hasReviewKey =
    secrets.data?.reviewModelApiKey === true ||
    secrets.data?.modelApiKey === true ||
    (control.reviewModel.provider === 'openai' && secrets.data?.openaiApiKey === true) ||
    (control.reviewModel.provider === 'anthropic' && secrets.data?.anthropicApiKey === true) ||
    (control.reviewModel.provider === 'google' && secrets.data?.googleApiKey === true);
  const workerErrors = validateWorkerSettings(control, { model: hasModelKey, reviewModel: hasReviewKey, search: secrets.data?.searchApiKey === true });
  const workerProblems = Object.entries(workerErrors);

  useEffect(() => {
    if (follow && logRef.current !== null) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logs, follow]);

  const clearLog = (): void => {
    void clear().catch((caught: unknown) => notify({ title: 'Could not clear logs', message: errorMessage(caught), tone: 'danger' }));
  };

  const restartServices = (): void => {
    void (async () => {
      try {
        await services.restart.mutateAsync();
        setConfirm(null);
        notify({ title: 'Services restarted' });
      } catch (caught) {
        notify({
          title: 'The services did not restart',
          message: errorMessage(caught),
          tone: 'danger',
        });
      }
    })();
  };

  const busy = services.busy;

  return (
    <div className="stack">
      <Section
        title="Local stack"
        description="What this app brings up on this machine, and how it is doing."
      >
        <p className="muted small">
          With services managed here, the app runs <span className="mono">docker compose up --wait</span> for
          Postgres and Redis and then starts the API and the worker as its own child processes. With
          management off, it starts the API and worker using your database and Redis URLs without
          starting Docker services.
        </p>

        {workerProblems.length === 0 ? (
          <InlineNote tone="ok">
            The worker configuration passes the same checks the worker applies at boot.
          </InlineNote>
        ) : (
          <InlineNote tone="warn">
            <strong>The worker cannot start yet.</strong> Fix these before Start services:{' '}
            {workerProblems.slice(0, 4).map(([field, message]) => (
              <span key={field}>
                <span className="mono">{field}</span> — {message}{' '}
              </span>
            ))}
            {workerProblems.length > 4 ? `…and ${String(workerProblems.length - 4)} more.` : null}
          </InlineNote>
        )}

        {status === null ? (
          <Skeleton lines={3} label="Loading service status" />
        ) : (
          <>
            <div className="stat-grid">
              <Stat
                label="Docker"
                value={status.docker}
                tone={dockerTone(status.docker)}
                icon="database"
                note="docker compose runs the local database and Redis"
              />
              <Stat
                label="API"
                value={status.api}
                tone={phaseTone(status.api)}
                icon="activity"
                note={status.apiHealthy ? 'health check is passing' : 'health check is not passing'}
              />
              <Stat
                label="Worker"
                value={status.worker}
                tone={phaseTone(status.worker)}
                icon="layers"
                note={status.workerReady ? 'ready to take runs' : 'not ready to take runs'}
              />
            </div>
            <KeyValue
              items={[
                { label: 'API URL', value: <span className="mono">{configuredApiUrl}</span> },
                { label: 'Project', value: activeProject?.name ?? 'none selected' },
                { label: 'Last update', value: fmtWhen(status.updatedAt) },
              ]}
            />
            {status.detail === null ? null : <p className="muted small">{status.detail}</p>}
          </>
        )}

        <div className="row">
          <Button
            icon="play"
            loading={services.start.isPending}
            disabled={busy || (status?.api === 'running' && status.worker === 'running') || status?.api === 'starting' || status?.worker === 'starting'}
            onClick={() => {
              services.start.mutate(undefined, {
                onError: (caught) =>
                  notify({
                    title: 'The services did not start',
                    message: errorMessage(caught),
                    tone: 'danger',
                  }),
              });
            }}
          >
            Start services
          </Button>
          <Button
            icon="stop"
            variant="danger"
            disabled={busy || status === null || status.api === 'stopped'}
            onClick={() => setConfirm('stop')}
          >
            Stop services…
          </Button>
          <Button
            icon="refresh"
            disabled={busy || status === null || status.api !== 'running'}
            onClick={() => setConfirm('restart')}
          >
            Restart services…
          </Button>
          <Button
            icon="refresh"
            disabled={busy || status === null || status.api !== 'running'}
            onClick={() => setConfirm('worker')}
          >
            Restart worker…
          </Button>
          <Button
            icon="stop"
            disabled={busy || status === null || status.worker !== 'running'}
            onClick={() => setConfirm('stop-worker')}
          >
            Stop worker…
          </Button>
        </div>
        <div className="row">
          <Button
            icon="activity"
            loading={services.startDocker.isPending}
            disabled={busy}
            onClick={() => {
              services.startDocker.mutate(undefined, {
                onSuccess: () => notify({ title: 'Docker engine is running', tone: 'ok' }),
                onError: (caught) =>
                  notify({ title: 'Docker did not start', message: errorMessage(caught), tone: 'danger' }),
              });
            }}
          >
            Start Docker Desktop
          </Button>
          <Button
            icon="external"
            onClick={() => {
              services.openDocker.mutate(undefined, {
                onError: (caught) =>
                  notify({ title: 'Could not open Docker', message: errorMessage(caught), tone: 'danger' }),
              });
            }}
          >
            Open Docker dashboard
          </Button>
          <Button
            icon="database"
            disabled={busy || status === null || status.docker === 'missing'}
            onClick={() => setConfirm('containers')}
          >
            Stop containers…
          </Button>
          <Button
            icon="file"
            onClick={() => {
              services.openCompose.mutate(undefined, {
                onError: (caught) =>
                  notify({ title: 'Could not open the compose file', message: errorMessage(caught), tone: 'danger' }),
              });
            }}
          >
            Open compose file
          </Button>
          <Button
            icon="play"
            loading={services.rebuildBackend.isPending}
            disabled={busy || repoRoot === null}
            onClick={() => {
              services.rebuildBackend.mutate(undefined, {
                onSuccess: () =>
                  notify({
                    title: 'Backend rebuilt',
                    message: 'Restart the services to use the new build.',
                    tone: 'ok',
                  }),
                onError: (caught) =>
                  notify({ title: 'The build failed', message: errorMessage(caught), tone: 'danger' }),
              });
            }}
          >
            Rebuild backend
          </Button>
        </div>

        {services.start.isError ? (
          <InlineNote tone="danger">{errorMessage(services.start.error)}</InlineNote>
        ) : null}
        {services.stop.isError ? (
          <InlineNote tone="danger">{errorMessage(services.stop.error)}</InlineNote>
        ) : null}
      </Section>

      <Section
        title="Service log"
        description="Docker, the API, the worker and this app, in arrival order."
        actions={
          <>
            <label className="check">
              <input
                type="checkbox"
                checked={follow}
                onChange={(event) => setFollow(event.target.checked)}
              />
              Follow
            </label>
            <Button size="sm" variant="ghost" icon="x" onClick={clearLog} disabled={visible.length === 0}>
              Clear
            </Button>
          </>
        }
      >
        <div className="row" role="group" aria-label="Filter the log by source">
          {(['all', 'docker', 'api', 'worker', 'app'] as const).map((source) => (
            <button
              key={source}
              type="button"
              className={cx('tab', logSource === source && 'active')}
              aria-pressed={logSource === source}
              onClick={() => setLogSource(source)}
            >
              {source}
            </button>
          ))}
        </div>
        {visible.length === 0 ? (
          <EmptyState
            icon="terminal"
            title="No log lines"
            body="Start the services to see what Docker, the API and the worker print. Lines arrive as they are produced, and only the last 2000 are kept."
          />
        ) : (
          <div
            ref={logRef}
            className="log"
            role="log"
            aria-live="polite"
            aria-label="Service log"
            tabIndex={0}
          >
            {visible.map((line, index) => (
              <div key={`${line.at}-${String(index)}`} className={`log-line ${line.stream}`}>
                <span className="log-time">{new Date(line.at).toLocaleTimeString()}</span>
                <span className="log-stream" title={`${line.source} ${line.stream}`}>
                  {line.stream === 'stderr' ? 'err' : 'out'}
                </span>
                <span className="log-text">
                  [{line.source}] {line.text}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Connections"
        description="Where the API and the worker connect. Edit a direct URL when the stack runs elsewhere."
      >
        <div className="grid-2">
          <Field
            label="Database URL"
            hint="postgres:// or postgresql://. The local stack uses the default below."
            error={errors['databaseUrl']}
          >
            {(props) => (
              <Input
                {...props}
                className="mono"
                value={control.databaseUrl}
                spellCheck={false}
                onChange={(event) => onControl({ ...control, databaseUrl: event.target.value })}
              />
            )}
          </Field>
          <Field
            label="Redis URL"
            hint="redis:// or rediss://. The local stack uses the default below."
            error={errors['redisUrl']}
          >
            {(props) => (
              <Input
                {...props}
                className="mono"
                value={control.redisUrl}
                spellCheck={false}
                onChange={(event) => onControl({ ...control, redisUrl: event.target.value })}
              />
            )}
          </Field>
          <Field label="API host" hint="The interface the API binds to; 127.0.0.1 keeps it local." error={errors['apiHost']}>
            {(props) => (
              <Input
                {...props}
                className="mono"
                value={control.apiHost}
                spellCheck={false}
                onChange={(event) => onControl({ ...control, apiHost: event.target.value })}
              />
            )}
          </Field>
          <NumberField
            fieldKey="apiPort"
            label="API port"
            hint="1–65535. The worker's API URL follows this."
            min={1}
            integer
            optional={false}
            value={control.apiPort}
            error={errors['apiPort']}
            onInvalid={onNumberIssue}
            onChange={(value) => onControl({ ...control, apiPort: value ?? 0 })}
          />
        </div>
        <div className="row">
          <Button
            size="sm"
            variant="ghost"
            icon="refresh"
            onClick={() =>
              onControl({
                ...control,
                databaseUrl: DEFAULT_CONTROL_SETTINGS.databaseUrl,
                redisUrl: DEFAULT_CONTROL_SETTINGS.redisUrl,
                apiHost: DEFAULT_CONTROL_SETTINGS.apiHost,
                apiPort: DEFAULT_CONTROL_SETTINGS.apiPort,
              })
            }
          >
            Use the local stack defaults
          </Button>
          <span className="muted small">Nothing is contacted until you save and start the services.</span>
        </div>
        <KeyValue
          items={[
            { label: 'Operator', value: control.apiOperator },
            {
              label: 'Roles',
              value: control.apiRoles.length === 0 ? 'none beyond the operator' : control.apiRoles.join(', '),
            },
            {
              label: 'Repository',
              value:
                repoRoot === null ? (
                  <span className="muted">not set — choose one under Harness</span>
                ) : (
                  <span className="mono" title={repoRoot}>
                    {shortPath(repoRoot, 72)}
                  </span>
                ),
            },
          ]}
        />
        <p className="muted small">
          The operator and its roles are read-only here: they come from the API token this app holds,
          and editing them in a settings file would not grant anything.
        </p>
      </Section>

      <Section title="What runs when the app opens" description="Each of these is saved with the rest of the control settings.">
        <Toggle
          label="Manage the services from this app"
          checked={control.manageServices}
          onChange={(checked) => onControl({ ...control, manageServices: checked })}
          hint="Off: use your database and Redis services. Start still launches the local API and worker."
        />
        <Toggle
          label="Start the services when the app opens"
          checked={control.autoStartServices}
          onChange={(checked) => onControl({ ...control, autoStartServices: checked })}
          hint="Only has an effect while the services are managed here."
        />
        <InlineNote tone="info">Successful runs stay in their workspace. Review the changes in Run detail, then promote them to your project.</InlineNote>
        <Toggle
          label="Ask before the chat applies a mutating tool call"
          checked={control.chatConfirmMutating}
          onChange={(checked) => onControl({ ...control, chatConfirmMutating: checked })}
          hint="Read-only tool calls still run without asking."
        />
      </Section>

      <ConfirmDialog
        open={confirm === 'stop'}
        title="Stop the API and worker?"
        description="The API and the worker are stopped. Postgres and Redis keep running; use “Stop containers” for those."
        confirmLabel="Stop API and worker"
        busy={services.stop.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          services.stop.mutate(undefined, {
            onSuccess: () => {
              setConfirm(null);
              notify({ title: 'Services stopped' });
            },
            onError: (caught) => {
              setConfirm(null);
              notify({
                title: 'The services did not stop',
                message: errorMessage(caught),
                tone: 'danger',
              });
            },
          });
        }}
      >
        <p>
          A run the worker is executing is interrupted. Nothing already written is undone, and the
          run is not automatically resumed when you start the services again.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm === 'containers'}
        title="Stop the Compose containers?"
        description="docker compose stop shuts Postgres and Redis down. The API and worker keep running and will report a dependency failure until the containers start again."
        confirmLabel="Stop containers"
        busy={services.stopContainers.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          services.stopContainers.mutate(undefined, {
            onSuccess: () => {
              setConfirm(null);
              notify({ title: 'Compose containers stopped', tone: 'ok' });
            },
            onError: (caught) => {
              setConfirm(null);
              notify({ title: 'The containers did not stop', message: errorMessage(caught), tone: 'danger' });
            },
          });
        }}
      >
        <p>
          Start the stack again to bring them back; their volumes are kept, so data survives the stop.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm === 'restart'}
        title="Restart the services?"
        description="The services are stopped and started again; the local stack keeps its data."
        confirmLabel="Restart services"
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={restartServices}
      >
        <p>
          A run in progress is interrupted. The API and the worker come back with the settings that
          were last saved — anything you have typed but not saved is not used.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm === 'worker'}
        title="Restart the worker?"
        description="Only the worker is restarted; the API and the containers keep running."
        confirmLabel="Restart worker"
        busy={services.restartWorker.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          services.restartWorker.mutate(undefined, {
            onSuccess: () => {
              setConfirm(null);
              notify({ title: 'Worker restarted' });
            },
            onError: (caught) => {
              setConfirm(null);
              notify({
                title: 'The worker did not restart',
                message: errorMessage(caught),
                tone: 'danger',
              });
            },
          });
        }}
      >
        <p>
          A run the worker is executing right now is interrupted, and this window cannot promise it
          resumes on its own. It comes back with the settings that were last saved.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirm === 'stop-worker'}
        title="Stop the worker?"
        description="The API and the Postgres/Redis containers stay running; only the worker stops taking jobs."
        confirmLabel="Stop worker"
        busy={services.stopWorker.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          services.stopWorker.mutate(undefined, {
            onSuccess: () => {
              setConfirm(null);
              notify({ title: 'Worker stopped; the API is unchanged' });
            },
            onError: (caught) => {
              setConfirm(null);
              notify({
                title: 'The worker did not stop',
                message: errorMessage(caught),
                tone: 'danger',
              });
            },
          });
        }}
      >
        <p>
          A run the worker is executing right now is interrupted. Nothing already written is undone,
          and this window cannot promise the run resumes when the worker starts again.
        </p>
      </ConfirmDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Providers and keys
// ---------------------------------------------------------------------------------------------

/** The local API token is generated, not typed. Rotation restarts a running API with the new value. */
function ApiTokenRow({ hasToken }: { hasToken: boolean }): ReactElement {
  const rotate = useRotateApiToken();
  const { notify } = useToast();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="stack">
      <div className="row">
        <Chip tone={hasToken ? 'ok' : 'danger'}>{hasToken ? 'generated' : 'missing'}</Chip>
        <span className="muted small">
          The token is created and held by the main process; it is never shown or editable. Rotating it
          restarts a running API so the two agree.
        </span>
      </div>
      <div className="row">
        <Button size="sm" icon="refresh" onClick={() => setConfirming(true)}>
          Rotate API token
        </Button>
      </div>
      <ConfirmDialog
        open={confirming}
        title="Rotate the local API token?"
        description="The API and this app share one generated token. A running API is restarted with the new token; an in-flight request fails and can be retried."
        confirmLabel="Rotate and restart"
        busy={rotate.isPending}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          rotate.mutate(undefined, {
            onSuccess: (result) => {
              setConfirming(false);
              notify({ title: 'API token rotated', message: result.detail, tone: 'ok' });
            },
            onError: (caught) =>
              notify({ title: 'The token was not rotated', message: errorMessage(caught), tone: 'danger' }),
          });
        }}
      >
        <p className="muted small">Nothing else in the app or the project folders changes.</p>
      </ConfirmDialog>
    </div>
  );
}

/** One write-only key. The stored value is never rendered: the input only holds what was typed. */
function KeyRow({
  name,
  label,
  hasKey,
  onSaved,
}: {
  name: SecretName;
  label: string;
  hasKey: boolean;
  onSaved?: (() => void) | undefined;
}): ReactElement {
  const save = useSaveSecrets();
  const clear = useClearSecret();
  const { notify } = useToast();
  const [value, setValue] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const saveKey = (): void => {
    const trimmed = value.trim();
    if (trimmed === '') {
      return;
    }
    save.mutate(
      { name, value: trimmed },
      {
        onSuccess: () => {
          setValue('');
          notify({
            title: `${label} saved`,
            message: 'Held by the main process; it will not be shown again.',
          });
          onSaved?.();
        },
        onError: (caught) =>
          notify({ title: `${label} was not saved`, message: errorMessage(caught), tone: 'danger' }),
      },
    );
  };

  const clearKey = (): void => {
    clear.mutate(name, {
      onSuccess: () => {
        setConfirmClear(false);
        notify({
          title: `${label} cleared`,
          message: 'A worker that needed it stops until a new key is saved.',
          tone: 'warn',
        });
      },
      onError: (caught) =>
        notify({ title: `${label} was not cleared`, message: errorMessage(caught), tone: 'danger' }),
    });
  };

  return (
    <div className="stack">
      <Field
        label={label}
        hint={
          hasKey
            ? 'A key is stored. Type a new one to replace it; the stored one cannot be read back.'
            : 'No key is stored for this name.'
        }
      >
        {(props) => (
          <div className="input-row">
            <Input
              {...props}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={value}
              placeholder={hasKey ? 'replace the stored key' : 'paste a key'}
              onChange={(event) => setValue(event.target.value)}
            />
            <Chip tone={hasKey ? 'ok' : 'neutral'} icon={hasKey ? 'check' : 'info'}>
              {hasKey ? 'key stored' : 'no key'}
            </Chip>
            <Button
              size="sm"
              variant="primary"
              icon="check"
              disabled={value.trim() === '' || save.isPending}
              loading={save.isPending}
              onClick={saveKey}
            >
              Save key
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="x"
              disabled={!hasKey || clear.isPending}
              loading={clear.isPending}
              onClick={() => setConfirmClear(true)}
            >
              Clear key
            </Button>
          </div>
        )}
      </Field>

      {save.isError ? <InlineNote tone="danger">{errorMessage(save.error)}</InlineNote> : null}

      <ConfirmDialog
        open={confirmClear}
        title={`Clear the ${label}?`}
        description="The stored key is deleted from this machine."
        confirmLabel="Clear key"
        busy={clear.isPending}
        onClose={() => setConfirmClear(false)}
        onConfirm={clearKey}
      >
        <p>
          Anything that needed this key fails until a new one is saved. The key cannot be recovered
          from this app — only replaced.
        </p>
        <p className="muted small">
          No value is shown here, now or afterwards: the window can never read a stored key back.
        </p>
      </ConfirmDialog>
    </div>
  );
}

function suggestedFamily(id: string): string {
  const lower = id.toLowerCase();
  if (lower.startsWith('gpt-') || lower.startsWith('o1') || lower.startsWith('o3')) {
    return 'openai';
  }
  if (lower.startsWith('claude-')) {
    return 'anthropic';
  }
  const prefix = lower.split('/')[0]?.replace(/[^a-z0-9_-]/g, '') ?? '';
  const known: Record<string, string> = {
    'z-ai': 'z-ai',
    'zai-org': 'z-ai',
    'moonshotai': 'moonshot',
    'minimaxai': 'minimax',
    'minimax': 'minimax',
    'qwen': 'qwen',
    'reflection': 'reflection',
    'deepseek': 'deepseek',
    'google': 'google',
    'meta': 'meta',
    'xai': 'xai',
    'mistral': 'mistral',
    'stepfun': 'stepfun',
    'nvidia': 'nvidia',
    'tencent': 'tencent',
  };
  return known[prefix] ?? (prefix === '' ? 'other' : prefix);
}

function ProvidersTab({ control, onControl, errors, onNumberIssue }: TabProps): ReactElement {
  const secrets = useSecretsStatus();
  const [catalogs, setCatalogs] = useState<Partial<Record<ProviderSlot, ModelInfo[]>>>({});
  const [catalogErrors, setCatalogErrors] = useState<Partial<Record<ProviderSlot, string>>>({});
  const [catalogLoading, setCatalogLoading] = useState<Partial<Record<ProviderSlot, boolean>>>({});
  const [routeTests, setRouteTests] = useState<Partial<Record<ProviderSlot, ModelTestResult>>>({});
  const [routeTesting, setRouteTesting] = useState<Partial<Record<ProviderSlot, boolean>>>({});
  const { notify } = useToast();

  const updateProvider = (slot: ProviderSlot, patch: Partial<ProviderConfig>): void => {
    onControl({ ...control, [slot]: { ...control[slot], ...patch } });
  };

  /**
   * A model list can only come from the saved base URL: save this route first, then ask. That is what
   * the button does, so the operator never meets a "save this Base URL" error for pressing it.
   */
  const loadModels = async (slot: ProviderSlot): Promise<void> => {
    setCatalogLoading((current) => ({ ...current, [slot]: true }));
    setCatalogErrors((current) => ({ ...current, [slot]: undefined }));
    try {
      const saved = await window.harness.settings.get();
      if (saved.control[slot].baseUrl !== control[slot].baseUrl || saved.control[slot].provider !== control[slot].provider) {
        await window.harness.settings.save({
          control: { ...saved.control, [slot]: { ...saved.control[slot], baseUrl: control[slot].baseUrl, provider: control[slot].provider } },
        });
      }
      const models = await window.harness.models.list(slot, control[slot].baseUrl);
      setCatalogs((current) => ({ ...current, [slot]: models }));
      notify({
        title: `${String(models.length)} model${models.length === 1 ? '' : 's'} found`,
        message: 'Choose one in the list below; the exact id fills the Model field.',
      });
    } catch (caught) {
      setCatalogErrors((current) => ({ ...current, [slot]: errorMessage(caught) }));
    } finally {
      setCatalogLoading((current) => ({ ...current, [slot]: false }));
    }
  };

  const testRoute = async (slot: ProviderSlot): Promise<void> => {
    setRouteTesting((current) => ({ ...current, [slot]: true }));
    setRouteTests((current) => ({ ...current, [slot]: undefined }));
    try {
      const saved = await window.harness.settings.get();
      await window.harness.settings.save({
        control: { ...saved.control, [slot]: control[slot] },
      });
      const result = await window.harness.models.test(slot);
      setRouteTests((current) => ({ ...current, [slot]: result }));
    } catch (caught) {
      setRouteTests((current) => ({
        ...current,
        [slot]: { ok: false, model: control[slot].model, ms: 0, reply: '', detail: errorMessage(caught) },
      }));
    } finally {
      setRouteTesting((current) => ({ ...current, [slot]: false }));
    }
  };

  return (
    <div className="stack">
      <Section
        title="Providers"
        description="Who the agent path and the review path call. These are settings; no key lives in them."
      >
        <InlineNote tone="info">
          Command Code: use the <strong>Use Command Code endpoint</strong> preset, then enter an exact
          model id from <span className="mono">GET https://api.commandcode.ai/provider/v1/models</span>{' '}
          (or Command Code&apos;s <span className="mono">/model</span>). The coder and reviewer must
          have different families. The app keeps its own chat history; it does not read Command Code
          CLI sessions or <span className="mono">~/.commandcode/auth.json</span>.
        </InlineNote>
        {PROVIDER_SLOTS.map((item) => (
          <div key={item.slot} className="stack">
            <h3>{item.label}</h3>
            <p className="muted small">{item.description}</p>
            <div className="row">
              <Button
                size="sm"
                variant="ghost"
                icon="check"
                onClick={() =>
                  updateProvider(item.slot, {
                    provider: 'openai',
                    baseUrl: COMMAND_CODE_BASE_URL,
                  })
                }
              >
                Use Command Code endpoint
              </Button>
            </div>
            <div className="grid-2">
              <Field label="Provider" hint="openai or anthropic; a compatible gateway uses the openai wire format.">
                {(props) => (
                  <Input
                    {...props}
                    className="mono"
                    value={control[item.slot].provider}
                    spellCheck={false}
                    onChange={(event) => updateProvider(item.slot, { provider: event.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Base URL"
                hint="API root. Command Code: https://api.commandcode.ai/provider — do not add /chat/completions."
              >
                {(props) => (
                  <Input
                    {...props}
                    className="mono"
                    value={control[item.slot].baseUrl}
                    spellCheck={false}
                    onChange={(event) => updateProvider(item.slot, { baseUrl: event.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Model"
                hint="The exact model id. Command Code ids look like deepseek/deepseek-v4-flash."
              >
                {(props) => (
                  <Input
                    {...props}
                    className="mono"
                    value={control[item.slot].model}
                    spellCheck={false}
                    onChange={(event) => updateProvider(item.slot, { model: event.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Family"
                hint="Declared family, e.g. deepseek, openai, anthropic. Coder and reviewer must differ."
              >
                {(props) => (
                  <Input
                    {...props}
                    className="mono"
                    value={control[item.slot].family}
                    spellCheck={false}
                    onChange={(event) => updateProvider(item.slot, { family: event.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="row">
              <Button
                size="sm"
                variant="ghost"
                icon="refresh"
                loading={catalogLoading[item.slot] === true}
                onClick={() => void loadModels(item.slot)}
              >
                Fetch models from this key
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="play"
                loading={routeTesting[item.slot] === true}
                onClick={() => void testRoute(item.slot)}
              >
                Test this route
              </Button>
              <span className="muted small">
                Fetch uses the saved base URL; Test sends one small completion and reports the result here.
              </span>
            </div>
            {routeTests[item.slot] === undefined ? null : routeTests[item.slot]?.ok === true ? (
              <InlineNote tone="ok">
                Route works: {routeTests[item.slot]?.model} answered “{routeTests[item.slot]?.reply || 'OK'}” in{' '}
                {fmtMs(routeTests[item.slot]?.ms ?? 0)}.
              </InlineNote>
            ) : (
              <InlineNote tone="danger">{routeTests[item.slot]?.detail ?? 'The route test failed.'}</InlineNote>
            )}
            {catalogErrors[item.slot] === undefined ? null : (
              <InlineNote tone="danger">{catalogErrors[item.slot]}</InlineNote>
            )}
            {catalogs[item.slot] === undefined ? null : (
              <Field
                label="Available models"
                hint={`${String(catalogs[item.slot]?.length ?? 0)} model(s) returned for this key. Choosing one fills the Model field and suggests a family when the field is empty.`}
              >
                {(props) => (
                  <Select
                    {...props}
                    value={
                      catalogs[item.slot]?.some(
                        (model) => model.id === control[item.slot].model,
                      ) === true
                        ? control[item.slot].model
                        : ''
                    }
                    onChange={(event) => {
                      const id = event.target.value;
                      if (id === '') {
                        return;
                      }
                      const current = control[item.slot].family.trim();
                      updateProvider(item.slot, {
                        model: id,
                        ...(current === '' ? { family: suggestedFamily(id) } : {}),
                      });
                    }}
                  >
                    <option value="">Choose a model…</option>
                    {(catalogs[item.slot] ?? []).map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.id}
                        {model.name === null || model.name === model.id ? '' : ` — ${model.name}`}
                        {model.contextWindow === null
                          ? ''
                          : ` · ${model.contextWindow.toLocaleString('en-US')} ctx`}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
            <h4>Prices</h4>
            <ProviderPriceFields
              control={control}
              which={item.slot}
              onControl={onControl}
              errors={errors}
              onNumberIssue={onNumberIssue}
            />
          </div>
        ))}
      </Section>

      <Section
        title="API keys"
        description="Write-only. A key is never rendered, logged or written into the settings file."
      >
        <InlineNote tone="info">
          Keys are held by the main process and encrypted with the operating system keychain (Electron{' '}
          <span className="mono">safeStorage</span>) where it is available. Where encryption is not
          available they last only for this process and are never written in plaintext. This window
          can set a key and see whether one exists; it can never read one back.
        </InlineNote>
        <InlineNote tone="info">
          Command Code: enter your provider API key under <strong>Model API key</strong>. The reviewer
          can use the same key; add it under <strong>Review model API key</strong> to be explicit, or
          leave that blank and the worker falls back to the generic model key. This is not a CLI login
          token, and pasting it here is the only place the app needs it.
        </InlineNote>
        {secrets.isError ? (
          <InlineNote tone="warn">
            Key status could not be read, so treat every key as unknown. {errorMessage(secrets.error)}
          </InlineNote>
        ) : null}
        {secrets.data === undefined && !secrets.isError ? (
          <Skeleton lines={2} label="Loading key status" />
        ) : null}
        <div className="stack">
          {PROVIDER_KEYS.map((row) => (
            <KeyRow
              key={row.name}
              name={row.name}
              label={row.label}
              hasKey={secrets.data?.[row.name] === true}
              onSaved={
                row.name === 'modelApiKey'
                  ? () => void loadModels('model')
                  : row.name === 'reviewModelApiKey'
                    ? () => void loadModels('reviewModel')
                    : undefined
              }
            />
          ))}
        </div>
      </Section>

      <Section
        title="Control API token"
        description="What this app presents to its own API. Rotating it replaces the token the API expects."
      >
        <ApiTokenRow hasToken={secrets.data?.apiToken === true} />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Agent path
// ---------------------------------------------------------------------------------------------

function PolicyActions({
  control,
  onControl,
}: {
  control: ControlSettings;
  onControl: (next: ControlSettings) => void;
}): ReactElement {
  const selected = new Set(control.policyAllowedActions);
  const extras = control.policyAllowedActions.filter(
    (action) => !POLICY_ACTIONS.some((known) => known.action === action),
  );
  const toggle = (action: string, on: boolean): void => {
    const next = on
      ? [...new Set([...control.policyAllowedActions, action])]
      : control.policyAllowedActions.filter((item) => item !== action);
    onControl({ ...control, policyAllowedActions: next });
  };

  return (
    <div className="stack">
      {control.policyAllowedActions.length === 0 ? (
        <InlineNote tone="danger">
          The allowlist is empty, which denies <strong>every</strong> action: no run can do anything.
          Unticking the last box stops the agent path rather than loosening it.
        </InlineNote>
      ) : (
        <InlineNote tone="warn">
          An empty allowlist denies everything. What is ticked below is exactly what the agent path may
          do; everything else is refused.
        </InlineNote>
      )}
      <div className="grid-2">
        {POLICY_ACTIONS.map((item) => (
          <Toggle
            key={item.action}
            label={item.action}
            checked={selected.has(item.action)}
            onChange={(checked) => toggle(item.action, checked)}
            hint={item.description}
          />
        ))}
      </div>
      <div className="row" aria-label="Allowed actions">
        {control.policyAllowedActions.length === 0 ? (
          <span className="muted small">nothing is allowed</span>
        ) : (
          control.policyAllowedActions.map((action) => (
            <Chip key={action} tone="ok" icon="check">
              {action}
            </Chip>
          ))
        )}
      </div>
      {extras.length === 0 ? null : (
        <p className="muted small">
          Also allowed, and kept as they are because this window does not know them: {extras.join(', ')}.
        </p>
      )}
    </div>
  );
}

function AgentTab({
  control,
  onControl,
  errors,
  onNumberIssue,
  commandText,
  commandErrors,
  onCommandText,
}: TabProps & {
  commandText: CommandText;
  commandErrors: Record<string, string>;
  onCommandText: (key: CommandKey, text: string) => void;
}): ReactElement {
  return (
    <div className="stack">
      <Section
        title="Agent path"
        description="How the worker runs the agent inside its container, and what it is allowed to do."
      >
        <Field label="Container image" hint="Every agent command runs in this image." error={errors['agentImage']}>
          {(props) => (
            <Input
              {...props}
              className="mono"
              value={control.agentImage}
              spellCheck={false}
              onChange={(event) => onControl({ ...control, agentImage: event.target.value })}
            />
          )}
        </Field>

        <div className="grid-2">
          <Field
            label="Checks"
            hint="One command per line (quoted arguments are kept), or a JSON list of commands."
            error={commandErrors['checks'] ?? errors['agentChecks']}
          >
            {(props) => (
              <Textarea
                {...props}
                className="mono"
                rows={4}
                spellCheck={false}
                value={commandText.checks}
                placeholder={'npm test\nnpm run lint'}
                onChange={(event) => onCommandText('checks', event.target.value)}
              />
            )}
          </Field>
          <Field
            label="Acceptance checks"
            hint="One command per line, or a JSON list. Leave empty when there are none."
            error={commandErrors['acceptance'] ?? errors['agentAcceptance']}
          >
            {(props) => (
              <Textarea
                {...props}
                className="mono"
                rows={4}
                spellCheck={false}
                value={commandText.acceptance}
                placeholder="npm test"
                onChange={(event) => onCommandText('acceptance', event.target.value)}
              />
            )}
          </Field>
        </div>
        <InlineNote tone="warn">
          A skipped check is not a pass. A command that cannot run — a missing tool, a sandbox that
          never starts — ends the run as unresolved or failed; it is never counted as a success.
        </InlineNote>

        <Field
          label="Install command"
          hint="One command: every argument on one line, or a JSON list of arguments. Empty means nothing is installed before the agent runs."
          error={commandErrors['install']}
        >
          {(props) => (
            <Textarea
              {...props}
              className="mono"
              rows={3}
              spellCheck={false}
              value={commandText.install}
              placeholder="npm install --ignore-scripts --no-audit --no-fund --no-bin-links"
              onChange={(event) => onCommandText('install', event.target.value)}
            />
          )}
        </Field>

        <div className="grid-2">
          <LineListField
            label="Install egress hosts"
            value={control.agentInstallEgress}
            onChange={(next) => onControl({ ...control, agentInstallEgress: next })}
            hint="Hosts the install command may reach, one per line."
            rows={3}
            placeholder="registry.npmjs.org"
          />
          <LineListField
            label="Install allowlist"
            value={control.agentInstallAllowlist}
            onChange={(next) => onControl({ ...control, agentInstallAllowlist: next })}
            hint="Packages the agent may add, one per line. A new package is refused unless it is named here."
            rows={3}
            placeholder="left-pad"
          />
        </div>

        <LineListField
          label="Agent egress hosts"
          value={control.agentEgress}
          onChange={(next) => onControl({ ...control, agentEgress: next })}
          hint="Hosts the agent itself may reach outside the sandbox, one per line. Empty means no egress."
          rows={3}
          placeholder="api.stripe.com"
        />

        <div className="grid-2">
          <NumberField
            fieldKey="maxRevisions"
            label="Max revisions"
            hint="At least 1. How many times a failed stage may be revised."
            min={1}
            integer
            optional={false}
            value={control.maxRevisions}
            error={errors['maxRevisions']}
            onInvalid={onNumberIssue}
            onChange={(value) => onControl({ ...control, maxRevisions: value ?? 0 })}
          />
          <NumberField
            fieldKey="maxTokens"
            label="Max tokens"
            hint="At least 1. The token ceiling for one agent call."
            min={1}
            integer
            optional={false}
            value={control.maxTokens}
            error={errors['maxTokens']}
            onInvalid={onNumberIssue}
            onChange={(value) => onControl({ ...control, maxTokens: value ?? 0 })}
          />
        </div>

        <Field
          label="Orchestration"
          hint="Adaptive lets the router climb to a stronger strategy when a stage fails; fixed keeps the route it was given."
        >
          {(props) => (
            <Select
              {...props}
              value={control.orchestration}
              onChange={(event) =>
                onControl({
                  ...control,
                  orchestration: event.target.value === 'adaptive' ? 'adaptive' : 'fixed',
                })
              }
            >
              <option value="adaptive">adaptive</option>
              <option value="fixed">fixed</option>
            </Select>
          )}
        </Field>

        <Toggle
          label="Research before building"
          checked={control.researchEnabled}
          onChange={(checked) => onControl({ ...control, researchEnabled: checked })}
          hint="Off: no research run can start, so the agent path begins from the brief alone. The search provider and source options live under Research sources."
        />
      </Section>

      <Section
        title="Policy allowlist"
        description="The actions the policy engine will authorise. Anything not listed is refused before it runs."
      >
        <PolicyActions control={control} onControl={onControl} />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Research sources
// ---------------------------------------------------------------------------------------------

const SEARCH_PROVIDER_OPTIONS: readonly { value: ControlSettings['searchProvider']; label: string }[] = [
  { value: 'auto', label: 'Auto — DuckDuckGo (no key)' },
  { value: 'duckduckgo', label: 'DuckDuckGo (no key)' },
  { value: 'brave', label: 'Brave Search API (key)' },
  { value: 'tavily', label: 'Tavily (key)' },
  { value: 'none', label: 'None — supplied sources only' },
];

/**
 * Where a research run's sources come from. DuckDuckGo reads its own no-script result pages and needs
 * no key; Brave and Tavily are optional keyed providers. This section governs the **worker's own**
 * research fetches — it is not sandbox egress and does not open anything for the agent path.
 */
function ResearchTab({ control, onControl, errors, onNumberIssue }: TabProps): ReactElement {
  const secrets = useSecretsStatus();
  const test = useTestSearch();
  const [result, setResult] = useState<Awaited<ReturnType<typeof window.harness.research.testSearch>> | null>(
    null,
  );
  const searchAllowed = control.policyAllowedActions.includes('web_search');
  const fetchAllowed = control.policyAllowedActions.includes('web_fetch');

  return (
    <div className="stack">
      <Section
        title="How research finds its sources"
        description="The agent plans its own queries and searches the web, unless you choose to supply the URLs. Search snippets are never evidence: only a fetched page can be quoted."
      >
        <Toggle
          label="Research is available"
          checked={control.researchEnabled}
          onChange={(checked) => onControl({ ...control, researchEnabled: checked })}
          hint="Off: no research or product run can start, and no search is ever made."
        />
        <Field
          label="Search provider"
          hint="Auto is DuckDuckGo: result-page reading with no key. Brave and Tavily are optional and need a key."
          error={errors['searchProvider']}
        >
          {(props) => (
            <Select
              {...props}
              value={control.searchProvider}
              onChange={(event) =>
                onControl({
                  ...control,
                  searchProvider: event.target.value as ControlSettings['searchProvider'],
                })
              }
            >
              {SEARCH_PROVIDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Toggle
          label="Read DuckDuckGo result pages"
          checked={control.searchDuckduckgoEnabled}
          onChange={(checked) => onControl({ ...control, searchDuckduckgoEnabled: checked })}
          hint="DuckDuckGo needs no key. Queries are sent one at a time with a pause between them, a bot challenge is reported rather than worked around, and the pages are read only for result links."
        />
        <Toggle
          label="Fall back to DuckDuckGo when a keyed provider fails"
          checked={control.searchAllowFallback}
          onChange={(checked) => onControl({ ...control, searchAllowFallback: checked })}
          hint="On: a failed Brave/Tavily call is recorded, and DuckDuckGo is tried. Off: the failure ends the search and is reported."
        />
        <InlineNote tone="info">
          These settings govern the worker&rsquo;s own research fetches from this machine. They are not
          sandbox egress and do not open any host for the agent path.
        </InlineNote>
        {searchAllowed ? null : (
          <InlineNote tone="warn">
            <strong>web_search</strong> is not in the policy allowlist, so a run that needs to find its own
            sources will be refused at the discover stage. Add it under Policy, or supply the sources.
          </InlineNote>
        )}
        {fetchAllowed ? null : (
          <InlineNote tone="warn">
            <strong>web_fetch</strong> is not in the policy allowlist, so no research source can be read.
          </InlineNote>
        )}
      </Section>

      <Section
        title="Search API key"
        description="Optional. Only Brave or Tavily need one; DuckDuckGo never does, and this key is not a model key."
      >
        <KeyRow
          name="searchApiKey"
          label="Search API key"
          hasKey={secrets.data?.searchApiKey === true}
          onSaved={() => setResult(null)}
        />
        {errors['searchApiKey'] === undefined ? null : (
          <InlineNote tone="warn">{errors['searchApiKey']}</InlineNote>
        )}
        <div className="row">
          <Button
            icon="activity"
            loading={test.isPending}
            onClick={() => {
              test.mutate(undefined, { onSuccess: (value) => setResult(value) });
            }}
          >
            Test search
          </Button>
          <span className="muted small">
            Runs one real query through the saved provider. DuckDuckGo works with no key.
          </span>
        </div>
        {test.isError ? <InlineNote tone="danger">{errorMessage(test.error)}</InlineNote> : null}
        {result === null ? null : (
          <InlineNote tone={result.ok ? 'info' : 'warn'}>
            {result.provider === null ? 'No provider answered. ' : `${result.provider}: `}
            {result.detail}
            {result.sample.length === 0 ? null : (
              <div className="muted small">{result.sample.join(' · ')}</div>
            )}
          </InlineNote>
        )}
      </Section>

      <Section
        title="Sources per run"
        description="The same limits the worker enforces; a run cannot ask for more."
      >
        <div className="grid-2">
          <NumberField
            label="Max sources per run"
            value={control.researchMaxSources}
            fieldKey="researchMaxSources"
            onInvalid={onNumberIssue}
            hint="1 to 25. The form offers exactly this number."
            error={errors['researchMaxSources']}
            min={1}
            integer
            optional={false}
            onChange={(value) => onControl({ ...control, researchMaxSources: value ?? 12 })}
          />
          <Field
            label="Timeframe"
            optional
            hint="Recency window such as 30d, 90d or 1y. Empty uses the provider's default."
          >
            {(props) => (
              <Input
                {...props}
                value={control.researchTimeframe}
                placeholder="90d"
                onChange={(event) => onControl({ ...control, researchTimeframe: event.target.value })}
              />
            )}
          </Field>
        </div>
        <div className="grid-2">
          <LineListField
            label="Only these domains"
            value={control.researchIncludeDomains}
            hint="One domain per line. Empty allows any domain."
            onChange={(next) => onControl({ ...control, researchIncludeDomains: next })}
            placeholder="example.com"
          />
          <LineListField
            label="Never these domains"
            value={control.researchExcludeDomains}
            hint="One domain per line. A result on one of these is excluded and the reason is shown."
            onChange={(next) => onControl({ ...control, researchExcludeDomains: next })}
          />
        </div>
      </Section>

      <Section
        title="Discovery limits"
        description="Advanced. These bound one run's search so a fallback provider is never hammered."
      >
        <div className="grid-2">
          <NumberField
            label="Max queries per round"
            value={control.researchMaxQueries}
            fieldKey="researchMaxQueries"
            onInvalid={onNumberIssue}
            hint="1 to 8."
            min={1}
            integer
            optional={false}
            onChange={(value) => onControl({ ...control, researchMaxQueries: value ?? 8 })}
          />
          <NumberField
            label="Max query rounds"
            value={control.researchMaxRounds}
            fieldKey="researchMaxRounds"
            onInvalid={onNumberIssue}
            hint="1 or 2. A second round only runs to cover a missing source category."
            min={1}
            integer
            optional={false}
            onChange={(value) => onControl({ ...control, researchMaxRounds: value ?? 2 })}
          />
        </div>
        <NumberField
          label="Max sources per host"
          value={control.researchPerHost}
          fieldKey="researchPerHost"
          onInvalid={onNumberIssue}
          hint="1 to 5. Keeps one site from becoming the whole market."
          min={1}
          integer
          optional={false}
          onChange={(value) => onControl({ ...control, researchPerHost: value ?? 2 })}
        />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Costs and policy tabs
// ---------------------------------------------------------------------------------------------

function CostsTab({ control, onControl, errors, onNumberIssue }: TabProps): ReactElement {
  return (
    <div className="stack">
      <Section
        title="Spending limits"
        description="What the worker is allowed to spend. Empty means no limit — it is not the same as zero."
      >
        <BudgetFields
          control={control}
          onControl={onControl}
          errors={errors}
          onNumberIssue={onNumberIssue}
        />
        <p className="muted small">
          Cost cap: {control.costCapUsd === null ? 'no cap' : fmtUsd(control.costCapUsd)} · per-run
          budget: {control.runBudgetUsd === null ? 'no limit' : fmtUsd(control.runBudgetUsd)}.
        </p>
      </Section>

      <Section
        title="Model prices"
        description="What usage is charged at. An empty price is unknown and is never treated as free."
      >
        <h3>Model</h3>
        <ProviderPriceFields
          control={control}
          which="model"
          onControl={onControl}
          errors={errors}
          onNumberIssue={onNumberIssue}
        />
        <h3>Review model</h3>
        <ProviderPriceFields
          control={control}
          which="reviewModel"
          onControl={onControl}
          errors={errors}
          onNumberIssue={onNumberIssue}
        />
      </Section>

      <InlineNote tone="warn">
        The worker reads the cost cap, the per-run budget and the prices from its environment when it
        starts. Saving here does not change a running worker: restart it (`Restart worker`) or the
        services after saving.
      </InlineNote>
    </div>
  );
}

function PolicyTab({ control, onControl }: TabProps): ReactElement {
  return (
    <div className="stack">
      <Section
        title="Allowed actions"
        description="The allowlist the policy engine checks before an agent action runs."
      >
        <PolicyActions control={control} onControl={onControl} />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Harness paths and appearance
// ---------------------------------------------------------------------------------------------

function PathRow({
  label,
  value,
  hint,
  onPick,
  onClear,
  extra,
}: {
  label: string;
  value: string | null;
  hint: string;
  onPick: () => void;
  onClear: () => void;
  extra?: ReactElement;
}): ReactElement {
  return (
    <Field label={label} hint={hint}>
      {(props) => (
        <>
          <div className="input-row">
            <Input {...props} value={value ?? ''} readOnly placeholder="not set" />
            <Button size="sm" icon="folder" onClick={onPick}>
              Browse
            </Button>
            {extra}
            <Button size="sm" variant="ghost" disabled={value === null} onClick={onClear}>
              Clear
            </Button>
          </div>
          {value === null ? null : (
            <p className="path-line" title={value}>
              {shortPath(value, 92)}
            </p>
          )}
        </>
      )}
    </Field>
  );
}

function HarnessTab({
  settings,
  onTop,
  onResetOnboarding,
}: {
  settings: Settings;
  onTop: (patch: Partial<Settings>) => void;
  onResetOnboarding: () => void;
}): ReactElement {
  const { notify } = useToast();

  const pickRepo = (): void => {
    void (async () => {
      const picked = await window.harness.dialog.directory('Choose the BUILDASAAS repository');
      if (picked === null) {
        return;
      }
      try {
        const snapshot = await window.harness.repo.validate(picked);
        onTop({ repoRoot: snapshot.root, harnessDir: null, resultsDir: null, libraryFile: null });
        notify({ title: 'Repository validated', message: snapshot.root });
      } catch (caught) {
        notify({
          title: 'That folder is not a BUILDASAAS checkout',
          message: errorMessage(caught),
          tone: 'danger',
        });
      }
    })();
  };

  const pickDirectory = (key: 'harnessDir' | 'resultsDir', title: string): void => {
    void (async () => {
      const picked = await window.harness.dialog.directory(title);
      if (picked !== null) {
        onTop({ [key]: picked });
      }
    })();
  };

  const pickLibrary = (): void => {
    void (async () => {
      const picked = await window.harness.dialog.file('Choose the experience library', [
        { name: 'JSON', extensions: ['json'] },
      ]);
      if (picked !== null) {
        onTop({ libraryFile: picked });
      }
    })();
  };

  const newLibrary = (): void => {
    void (async () => {
      const picked = await window.harness.dialog.save(
        'Where should the experience library live?',
        settings.libraryFile ?? undefined,
      );
      if (picked !== null) {
        onTop({ libraryFile: picked });
      }
    })();
  };

  return (
    <div className="stack">
      <Section
        title="Repository and paths"
        description="The folders this app reads. A path can only be set through the picker — the app does not read a path you type."
      >
        <PathRow
          label="Repository root"
          value={settings.repoRoot}
          hint="The BUILDASAAS checkout. Choosing one validates it and clears the paths below."
          onPick={pickRepo}
          onClear={() =>
            onTop({ repoRoot: null, harnessDir: null, resultsDir: null, libraryFile: null })
          }
        />
        <PathRow
          label="Harness folder"
          value={settings.harnessDir}
          hint="Where the harness components are read from."
          onPick={() => pickDirectory('harnessDir', 'Choose the harness folder')}
          onClear={() => onTop({ harnessDir: null })}
        />
        <PathRow
          label="Results folder"
          value={settings.resultsDir}
          hint="Where benchmark results are read from. The default is benchmark/.out."
          onPick={() => pickDirectory('resultsDir', 'Choose the results folder')}
          onClear={() => onTop({ resultsDir: null })}
        />
        <PathRow
          label="Experience library"
          value={settings.libraryFile}
          hint="A JSON file of past experiences. Browse for one, or choose where a new one should live."
          onPick={pickLibrary}
          onClear={() => onTop({ libraryFile: null })}
          extra={
            <Button size="sm" variant="ghost" icon="plus" onClick={newLibrary}>
              New file…
            </Button>
          }
        />
      </Section>

      <Section title="Appearance" description="These apply to this window only.">
        <Field label="Theme">
          {(props) => (
            <Select
              {...props}
              value={settings.theme}
              onChange={(event) => onTop({ theme: event.target.value as Theme })}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          )}
        </Field>
        <Toggle
          label="Reduce motion"
          checked={settings.reduceMotion}
          onChange={(checked) => onTop({ reduceMotion: checked })}
          hint="Also respects the operating system's reduced-motion preference."
        />
      </Section>

      <Section title="Onboarding" description="Show the first-run checklist again. Nothing is deleted.">
        <div className="row">
          <Button variant="ghost" icon="refresh" onClick={onResetOnboarding}>
            Show onboarding again
          </Button>
          <span className="muted small">
            {settings.onboardingDone ? 'Onboarding is currently done.' : 'Onboarding is currently pending.'}
          </span>
        </div>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------

/**
 * Every control setting in one place. The page keeps a full draft of the settings object (including
 * the harness paths and appearance) and saves it whole, so no field is silently dropped; a change
 * that is not saved changes nothing. Secrets are deliberately absent: keys go through the separate
 * write-only channel in Providers & keys.
 */
export function ControlSettingsPage(): ReactElement {
  const settings = useSettings();
  const save = useSaveSettings();
  const services = useServiceActions();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [tab, setTab] = useState<TabId>('services');
  const [form, setForm] = useState<Settings | null>(null);
  const [commandText, setCommandText] = useState<CommandText | null>(null);
  const [commandErrors, setCommandErrors] = useState<Record<string, string>>({});
  const [numberIssues, setNumberIssues] = useState<Record<string, string>>({});
  const [needsRestart, setNeedsRestart] = useState(false);
  const [restartOpen, setRestartOpen] = useState<'worker' | 'services' | null>(null);
  const [reloadOpen, setReloadOpen] = useState(false);

  useEffect(() => {
    if (settings.data !== undefined && form === null) {
      setForm(settings.data);
      setCommandText(commandTextOf(settings.data.control));
    }
  }, [settings.data, form]);

  const reportNumberIssue = useCallback((key: string, message: string | null): void => {
    setNumberIssues((current) => {
      if (message === null) {
        if (current[key] === undefined) {
          return current;
        }
        const next = { ...current };
        delete next[key];
        return next;
      }
      if (current[key] === message) {
        return current;
      }
      return { ...current, [key]: message };
    });
  }, []);

  const setControl = useCallback((next: ControlSettings): void => {
    setForm((current) => (current === null ? current : { ...current, control: next }));
  }, []);

  const setTop = useCallback((patch: Partial<Settings>): void => {
    setForm((current) => (current === null ? current : { ...current, ...patch }));
  }, []);

  const onCommandText = (key: CommandKey, text: string): void => {
    setCommandText((current) => (current === null ? current : { ...current, [key]: text }));
    if (form === null) {
      return;
    }
    const applied = applyCommandText(form.control, key, text);
    if (applied.control !== form.control) {
      setForm({ ...form, control: applied.control });
    }
    setCommandErrors((current) => {
      const next = { ...current };
      if (applied.error === null) {
        delete next[key];
      } else {
        next[key] = applied.error;
      }
      return next;
    });
  };

  const errors: Record<string, string> =
    form === null
      ? {}
      : { ...validateSettings(form), ...commandErrors, ...numberIssues };
  const errorCount = Object.keys(errors).length;
  const errorList = useMemo(() => Object.values(errors), [errors]);

  const resetOnboarding = (): void => {
    save.mutate(
      { onboardingDone: false },
      {
        onSuccess: () => {
          setForm((current) => (current === null ? current : { ...current, onboardingDone: false }));
          notify({ title: 'Onboarding will show again', message: 'Nothing was deleted.' });
          void navigate('/onboarding');
        },
        onError: (caught) =>
          notify({
            title: 'Onboarding was not reset',
            message: errorMessage(caught),
            tone: 'danger',
          }),
      },
    );
  };

  const reload = (): void => {
    void (async () => {
      try {
        const result = await settings.refetch();
        if (result.data === undefined) {
          notify({ title: 'Nothing was reloaded', message: 'No settings were returned.', tone: 'warn' });
          return;
        }
        setForm(result.data);
        setCommandText(commandTextOf(result.data.control));
        setCommandErrors({});
        setNumberIssues({});
        setNeedsRestart(false);
        setReloadOpen(false);
        notify({ title: 'Settings reloaded', message: 'Unsaved edits were discarded.' });
      } catch (caught) {
        notify({ title: 'Settings were not reloaded', message: errorMessage(caught), tone: 'danger' });
      }
    })();
  };

  const commit = (): void => {
    if (form === null) {
      return;
    }
    if (errorCount > 0) {
      notify({
        title: 'Nothing was saved',
        message: `${String(errorCount)} field(s) need attention. Your edits are still here.`,
        tone: 'warn',
      });
      return;
    }
    save.mutate(form, {
      onSuccess: (saved) => {
        setForm(saved);
        setCommandText(commandTextOf(saved.control));
        setCommandErrors({});
        setNeedsRestart(true);
        notify({
          title: 'Control settings saved',
          message: 'Restart the worker or the services so they read the new values.',
        });
      },
      onError: (caught) =>
        notify({
          title: 'Settings were not saved',
          message: errorMessage(caught),
          tone: 'danger',
        }),
    });
  };

  const restartWorker = (): void => {
    services.restartWorker.mutate(undefined, {
      onSuccess: () => {
        setRestartOpen(null);
        setNeedsRestart(false);
        notify({ title: 'Worker restarted' });
      },
      onError: (caught) => {
        setRestartOpen(null);
        notify({
          title: 'The worker did not restart',
          message: errorMessage(caught),
          tone: 'danger',
        });
      },
    });
  };

  const restartServices = (): void => {
    void (async () => {
      try {
        await services.restart.mutateAsync();
        setRestartOpen(null);
        setNeedsRestart(false);
        notify({ title: 'Services restarted' });
      } catch (caught) {
        notify({
          title: 'The services did not restart',
          message: errorMessage(caught),
          tone: 'danger',
        });
      }
    })();
  };

  if (settings.isPending) {
    return (
      <Page
        eyebrow="Control plane"
        title="Control settings"
        description="Services, providers, the agent path, costs, policy and the local harness."
      >
        <Skeleton lines={8} label="Loading control settings" />
      </Page>
    );
  }
  if (settings.isError || form === null || commandText === null) {
    return (
      <Page
        eyebrow="Control plane"
        title="Control settings"
        description="Services, providers, the agent path, costs, policy and the local harness."
      >
        <ErrorState
          title="Control settings could not be loaded"
          message={settings.isError ? errorMessage(settings.error) : 'No settings were returned.'}
          onRetry={() => void settings.refetch()}
        />
      </Page>
    );
  }

  const busy = services.start.isPending || services.stop.isPending || services.restartWorker.isPending;

  return (
    <Page
      eyebrow="Control plane"
      title="Control settings"
      description="Services, providers, the agent path, costs, policy and the local harness. Secrets are saved separately and never appear here."
      actions={
        <>
          <Button icon="refresh" onClick={() => setReloadOpen(true)} disabled={save.isPending}>
            Reload…
          </Button>
          <Button icon="check" variant="primary" loading={save.isPending} onClick={commit}>
            Save control settings
          </Button>
        </>
      }
    >
      <Tabs<TabId> items={TABS} value={tab} onChange={setTab} label="Control settings sections" />

      {errorCount === 0 ? null : (
        <InlineNote tone="warn">
          <div className="stack">
            <strong>
              {String(errorCount)} field(s) need attention before this can be saved.
            </strong>
            <ul>
              {errorList.slice(0, 4).map((message, index) => (
                <li key={`${String(index)}-${message}`}>{message}</li>
              ))}
            </ul>
            {errorList.length > 4 ? (
              <span className="muted small">…and {String(errorList.length - 4)} more.</span>
            ) : null}
          </div>
        </InlineNote>
      )}

      {save.isError ? (
        <InlineNote tone="danger">{errorMessage(save.error)}</InlineNote>
      ) : null}

      {needsRestart ? (
        <InlineNote tone="warn">
          <div className="stack">
            <span>
              Saved. The worker reads its provider, cost and policy settings from the environment when
              it starts, so restart it to apply them. Restarting interrupts a run that is in progress.
            </span>
            <div className="row">
              <Button
                size="sm"
                icon="refresh"
                disabled={busy}
                onClick={() => setRestartOpen('worker')}
              >
                Restart worker…
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="refresh"
                disabled={busy}
                onClick={() => setRestartOpen('services')}
              >
                Restart services…
              </Button>
            </div>
          </div>
        </InlineNote>
      ) : null}

      {tab === 'services' ? (
        <ServicesTab
          control={form.control}
          onControl={setControl}
          errors={errors}
          onNumberIssue={reportNumberIssue}
          services={services}
          repoRoot={form.repoRoot}
        />
      ) : null}

      {tab === 'providers' ? (
        <ProvidersTab
          control={form.control}
          onControl={setControl}
          errors={errors}
          onNumberIssue={reportNumberIssue}
        />
      ) : null}

      {tab === 'agent' ? (
        <AgentTab
          control={form.control}
          onControl={setControl}
          errors={errors}
          onNumberIssue={reportNumberIssue}
          commandText={commandText}
          commandErrors={commandErrors}
          onCommandText={onCommandText}
        />
      ) : null}

      {tab === 'research' ? (
        <ResearchTab
          control={form.control}
          onControl={setControl}
          errors={errors}
          onNumberIssue={reportNumberIssue}
        />
      ) : null}

      {tab === 'costs' ? (
        <CostsTab
          control={form.control}
          onControl={setControl}
          errors={errors}
          onNumberIssue={reportNumberIssue}
        />
      ) : null}

      {tab === 'policy' ? (
        <PolicyTab
          control={form.control}
          onControl={setControl}
          errors={errors}
          onNumberIssue={reportNumberIssue}
        />
      ) : null}

      {tab === 'harness' ? (
        <HarnessTab
          settings={form}
          onTop={setTop}
          onResetOnboarding={resetOnboarding}
        />
      ) : null}

      <ConfirmDialog
        open={reloadOpen}
        title="Reload the saved settings?"
        description="Everything on this page is replaced by what is saved on disk."
        confirmLabel="Reload settings"
        busy={false}
        onClose={() => setReloadOpen(false)}
        onConfirm={reload}
      >
        <p>
          Any edit you have typed on this page but not saved is discarded. Nothing is written and no
          service is touched.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={restartOpen === 'worker'}
        title="Restart the worker?"
        description="The worker is stopped and started again so it reads the saved settings."
        confirmLabel="Restart worker"
        busy={services.restartWorker.isPending}
        onClose={() => setRestartOpen(null)}
        onConfirm={restartWorker}
      >
        <p>
          A run the worker is executing right now is interrupted, and this window cannot promise it
          resumes on its own. Check the runs list first if something is in progress.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={restartOpen === 'services'}
        title="Restart the services?"
        description="The API and the worker are stopped and started again; the local database and Redis keep their data."
        confirmLabel="Restart services"
        busy={busy}
        onClose={() => setRestartOpen(null)}
        onConfirm={restartServices}
      >
        <p>A run in progress is interrupted. Nothing already written is undone.</p>
      </ConfirmDialog>
    </Page>
  );
}
