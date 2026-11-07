import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import type { CliCommandId } from '../../shared/ipc.js';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Field,
  InlineNote,
  Input,
  Page,
  Section,
  Select,
  Skeleton,
  useToast,
} from '../components/ui.js';
import { fmtDuration, fmtDate } from '../format.js';
import { useCli, useRepo } from '../hooks.js';

type FieldKind = 'text' | 'dir' | 'file';

interface FieldSpec {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  placeholder?: string;
  hint?: string;
}

interface CommandSpec {
  id: CliCommandId;
  label: string;
  description: string;
  fields: readonly FieldSpec[];
  slow?: boolean;
}

const COMMANDS: readonly CommandSpec[] = [
  {
    id: 'tasks',
    label: 'List tasks',
    description: 'List the corpus, its set plans and the recorded split.',
    fields: [],
  },
  {
    id: 'check',
    label: 'Check split and checksums',
    description: 'Verify the recorded split, checksums and freeze state.',
    fields: [],
  },
  {
    id: 'lint',
    label: 'Lint the corpus',
    description: 'The authoring checklist: hidden tests, provenance, ids, splits.',
    fields: [],
  },
  {
    id: 'self-test',
    label: 'Harness self-test',
    description: 'Drive the harness safety properties with fixtures. Takes several minutes.',
    fields: [],
    slow: true,
  },
  {
    id: 'verify-live',
    label: 'Live wiring check',
    description: 'Preflight the live environment and drive a fake-model end-to-end. Spends nothing.',
    fields: [],
  },
  {
    id: 'benchmark-build',
    label: 'Build benchmark',
    description: 'Compile benchmark/dist with the repository TypeScript compiler.',
    fields: [],
  },
  {
    id: 'harness-dir',
    label: 'Validate harness',
    description: 'Validate an editable harness tree and print every discard-rule problem.',
    fields: [{ key: 'dir', label: 'Harness folder', kind: 'dir', required: true }],
  },
  {
    id: 'harness-compose',
    label: 'Compose harness',
    description: 'Compose the edits the probe JSON supports and write the output tree.',
    fields: [
      { key: 'base', label: 'Base harness', kind: 'dir', required: true },
      { key: 'input', label: 'Probe JSON', kind: 'file', required: true },
      { key: 'out', label: 'Output folder', kind: 'dir', required: true },
    ],
  },
  {
    id: 'harness-library',
    label: 'Harness library',
    description: 'Print the experience-library index.',
    fields: [{ key: 'file', label: 'Library JSON', kind: 'file', required: true }],
  },
  {
    id: 'outcomes',
    label: 'Analyse outcomes',
    description: 'What the routing decisions in a pass led to; optionally fit a learned router.',
    fields: [
      { key: 'in', label: 'Results JSON', kind: 'file', required: true },
      { key: 'fit', label: 'Write learned router', kind: 'file' },
    ],
  },
  {
    id: 'compare',
    label: 'Compare results',
    description: 'Paired per-task difference, bootstrap interval and sign test.',
    fields: [
      { key: 'left', label: 'Left results', kind: 'file', required: true },
      { key: 'right', label: 'Right results', kind: 'file', required: true },
      { key: 'criterion', label: 'Criterion', kind: 'text', placeholder: '0.40' },
      { key: 'ceiling', label: 'Ceiling', kind: 'text', placeholder: '0.85' },
    ],
  },
  {
    id: 'route',
    label: 'Route dev tasks',
    description: 'Where a router rules file sends each dev task, offline.',
    fields: [{ key: 'rules', label: 'Router rules', kind: 'file', required: true }],
  },
  {
    id: 'train',
    label: 'Training pipeline',
    description: 'The dev-only training pipeline over dev traces.',
    fields: [
      { key: 'traces', label: 'Traces JSON', kind: 'file', required: true },
      { key: 'routes', label: 'Routes JSON', kind: 'file' },
      { key: 'out', label: 'Output folder', kind: 'dir' },
    ],
  },
  {
    id: 'verify',
    label: 'Full verify (slow)',
    description: 'Build, typecheck, lint, offline tests and the docs gate through pnpm.',
    fields: [],
    slow: true,
  },
];

function pickFor(kind: FieldKind, label: string): Promise<string | null> {
  return kind === 'dir'
    ? window.harness.dialog.directory(label)
    : window.harness.dialog.file(label, [{ name: 'JSON', extensions: ['json'] }]);
}

export function Console(): ReactElement {
  const cli = useCli();
  const repo = useRepo();
  const { notify } = useToast();
  const [commandId, setCommandId] = useState<CliCommandId>('tasks');
  const [values, setValues] = useState<Record<string, string>>({});
  const [follow, setFollow] = useState(true);
  const [missing, setMissing] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const command = COMMANDS.find((entry) => entry.id === commandId) ?? COMMANDS[0];

  useEffect(() => {
    if (follow && logRef.current !== null) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [cli.events, follow]);

  const output = useMemo(() => cli.events.map((event) => event.text).join(''), [cli.events]);

  const start = async (): Promise<void> => {
    setMissing(null);
    if (command === undefined) {
      return;
    }
    const required = command.fields.filter((field) => field.required === true);
    const absent = required.filter((field) => (values[field.key] ?? '').trim() === '');
    if (absent.length > 0) {
      setMissing(absent.map((field) => field.label).join(', '));
      return;
    }
    const args: Record<string, string> = {};
    for (const field of command.fields) {
      const value = (values[field.key] ?? '').trim();
      if (value !== '') {
        args[field.key] = value;
      }
    }
    try {
      await cli.start({ command: command.id, args });
    } catch (caught) {
      notify({
        title: 'Could not start the command',
        message: caught instanceof Error ? caught.message : String(caught),
        tone: 'danger',
      });
    }
  };

  const choose = async (field: FieldSpec): Promise<void> => {
    const picked = await pickFor(field.kind, field.label);
    if (picked !== null) {
      setValues((current) => ({ ...current, [field.key]: picked }));
    }
  };

  return (
    <Page
      eyebrow="Allowlisted commands"
      title="Console"
      description="Run the safe harness commands and watch stdout and stderr as they land. Values are passed as argv arrays, never through a shell."
      actions={
        <>
          <Button
            icon="play"
            variant="primary"
            loading={cli.starting}
            disabled={cli.active !== null || command === undefined}
            onClick={() => void start()}
          >
            Run
          </Button>
          <Button
            icon="stop"
            variant="danger"
            disabled={cli.active === null}
            onClick={() => {
              void cli.stop();
            }}
          >
            Stop
          </Button>
          <Button
            icon="x"
            variant="ghost"
            disabled={cli.events.length === 0 && cli.exit === null}
            onClick={() => cli.clear()}
          >
            Clear
          </Button>
          <Button
            icon="copy"
            variant="ghost"
            disabled={output === ''}
            onClick={() => {
              void navigator.clipboard.writeText(output).catch(() => undefined);
              notify({ title: 'Output copied' });
            }}
          >
            Copy
          </Button>
        </>
      }
    >
      {repo.data?.benchmarkCli === false ? (
        <InlineNote tone="warn">
          The benchmark CLI is missing. Run <strong>Build benchmark</strong> below once; every other
          benchmark command needs it.
        </InlineNote>
      ) : null}

      <div className="console-grid">
        <Card>
          <div className="panel-head">
            <h2>Command</h2>
            <Chip tone="neutral">{cli.active === null ? 'idle' : 'running'}</Chip>
          </div>
          <Field label="Command" hint={command?.description}>
            {(props) => (
              <Select
                {...props}
                value={commandId}
                onChange={(event) => {
                  setCommandId(event.target.value as CliCommandId);
                  setMissing(null);
                }}
              >
                {COMMANDS.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {command?.slow === true ? (
            <InlineNote tone="warn">
              This command is long-running. Its output streams here; you can stop it, but a stop leaves the
              work incomplete.
            </InlineNote>
          ) : null}
          {command !== undefined && command.fields.length > 0 ? (
            <div className="stack">
              {command.fields.map((field) => (
                <Field key={field.key} label={field.label} optional={field.required !== true} hint={field.hint}>
                  {(props) => (
                    <div className="input-row">
                      <Input
                        {...props}
                        value={values[field.key] ?? ''}
                        placeholder={field.placeholder ?? 'choose a file or folder'}
                        onChange={(event) =>
                          setValues((current) => ({ ...current, [field.key]: event.target.value }))
                        }
                      />
                      <Button size="sm" variant="ghost" icon="folder" onClick={() => void choose(field)}>
                        Browse
                      </Button>
                    </div>
                  )}
                </Field>
              ))}
            </div>
          ) : null}
          {missing !== null ? (
            <InlineNote tone="danger">Required: {missing}</InlineNote>
          ) : null}
          {cli.error !== null ? <InlineNote tone="danger">{cli.error}</InlineNote> : null}
        </Card>

        <Card className="console-output-card">
          <div className="panel-head">
            <div>
              <h2>Output</h2>
              <span className="muted small">
                {cli.active === null
                  ? cli.exit === null
                    ? 'Nothing has run yet.'
                    : 'Last run finished.'
                  : `${cli.active.label} · started ${fmtDate(cli.active.startedAt)}`}
              </span>
            </div>
            <label className="check">
              <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
              Follow
            </label>
          </div>
          {cli.exit !== null ? (
            <div className="console-exit">
              <Chip tone={cli.exit.code === 0 ? 'ok' : 'danger'} icon={cli.exit.code === 0 ? 'check' : 'alert'}>
                {cli.exit.code === 0 ? 'exit 0' : `exit ${cli.exit.code ?? 'signal'}`}
              </Chip>
              <span className="muted small">
                {fmtDuration(cli.exit.durationMs)}
                {cli.exit.signal === null ? '' : ` · signal ${cli.exit.signal}`}
                {cli.exit.truncated ? ' · output truncated' : ''}
              </span>
            </div>
          ) : null}
          {cli.events.length === 0 ? (
            <EmptyState
              icon="terminal"
              title={cli.active === null ? 'No output yet' : 'Waiting for output'}
              body="Choose a command and press Run. Output is streamed as it is produced; nothing is written to the repository by this screen."
            />
          ) : (
            <div
              ref={logRef}
              className="log"
              role="log"
              aria-live="polite"
              aria-label="Command output"
              tabIndex={0}
            >
              {cli.events.map((event, index) => (
                <div key={`${event.id}-${String(index)}`} className={`log-line ${event.stream}`}>
                  <span className="log-time">{new Date(event.at).toLocaleTimeString()}</span>
                  <span className="log-stream">{event.stream === 'stderr' ? 'err' : 'out'}</span>
                  <span className="log-text">{event.text}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Section title="Session history" description="The last commands in this window. Output is kept only for the latest run.">
        {cli.history.length === 0 ? (
          <p className="muted">No command has run in this window.</p>
        ) : (
          <ul className="history-list">
            {cli.history.map((entry) => (
              <li key={entry.info.id}>
                <Chip tone={entry.status === 'running' ? 'info' : entry.status === 'done' ? 'ok' : 'danger'}>
                  {entry.status}
                </Chip>
                <span>{entry.info.label}</span>
                <span className="muted small">{fmtDate(entry.info.startedAt)}</span>
                <span className="muted small">
                  {entry.exit === null ? 'running…' : `${entry.exit.code === 0 ? 'exit 0' : `exit ${entry.exit.code ?? 'signal'}`} · ${fmtDuration(entry.exit.durationMs)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {repo.isPending ? <Skeleton lines={2} label="Checking the repository" /> : null}
      {repo.isError ? (
        <ErrorState
          title="The repository could not be read"
          message={repo.error instanceof Error ? repo.error.message : String(repo.error)}
        />
      ) : null}
    </Page>
  );
}
