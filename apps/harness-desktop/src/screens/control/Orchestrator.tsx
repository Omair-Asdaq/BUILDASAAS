import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import type { ChatCitation, ChatMessage, ChatSessionSummary, ChatToolCall } from '../../../shared/ipc.js';
import { Markdown } from '../../components/Markdown.js';
import {
  Button,
  Card,
  Chip,
  Dialog,
  EmptyState,
  Field,
  InlineNote,
  Input,
  Page,
  Skeleton,
  Textarea,
  cx,
} from '../../components/ui.js';
import { useChat, useSecretsStatus, useServiceStatus } from '../../control/hooks.js';
import { fmtDuration, fmtNumber } from '../../format.js';
import { useSettings } from '../../hooks.js';

const STATUS_TEXT: Record<string, string> = {
  idle: 'Ready',
  thinking: 'Thinking',
  'tool-running': 'Running tools',
  'waiting-approval': 'Waiting for your approval',
  done: 'Ready',
  failed: 'Last turn failed',
};

function humanTool(name: string): string {
  return name.replace(/_/g, ' ');
}

function argumentSummary(call: ChatToolCall): string {
  const entries = Object.entries(call.arguments).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return 'no arguments';
  }
  return entries
    .slice(0, 3)
    .map(([key, value]) => {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return `${key}: ${text !== undefined && text.length > 42 ? `${text.slice(0, 39)}…` : (text ?? '')}`;
    })
    .join(' · ');
}

function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? 'null';
  } catch {
    return String(value);
  }
}

/** Only primitives render inline; an object stays behind the Raw JSON disclosure. */
function display(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '…';
}

function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null) : [];
}

/** A typed preview for the tools whose answer has a shape; anything else stays behind Raw JSON. */
function ToolPreview({ call }: { call: ChatToolCall }): ReactElement | null {
  if (call.result === undefined) {
    return null;
  }
  if (call.name === 'get_service_status' && typeof call.result === 'object' && call.result !== null) {
    const status = call.result as Record<string, unknown>;
    return (
      <div className="row">
        {['docker', 'api', 'worker'].map((key) => (
          <Chip key={key} tone={status[key] === 'running' || status[key] === 'available' ? 'ok' : 'neutral'}>
            {key} {display(status[key])}
          </Chip>
        ))}
      </div>
    );
  }
  if (call.name === 'list_runs' || call.name === 'list_approvals' || call.name === 'list_project_runs') {
    const rows = asRows(call.result);
    if (rows.length === 0) {
      return <p className="muted small">No rows.</p>;
    }
    const columns = Object.keys(rows[0] ?? {}).slice(0, 4);
    return (
      <div className="table-wrap mini" tabIndex={0}>
        <table>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 8).map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <td key={column}>{display(row[column]).slice(0, 48)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > 8 ? <p className="muted small">Showing 8 of {fmtNumber(rows.length)} rows.</p> : null}
      </div>
    );
  }
  if (call.name === 'get_run_artifacts' && typeof call.result === 'object' && call.result !== null) {
    const artifacts = call.result as Record<string, unknown>;
    return (
      <div className="row">
        <Chip tone="neutral">builds {Array.isArray(artifacts.builds) ? artifacts.builds.length : 0}</Chip>
        <Chip tone="neutral">contexts {Array.isArray(artifacts.contexts) ? artifacts.contexts.length : 0}</Chip>
        <Chip tone="neutral">files {typeof artifacts.fileCount === 'number' ? String(artifacts.fileCount) : '0'}</Chip>
        <Chip tone={artifacts.verification === null ? 'warn' : 'ok'}>
          {artifacts.verification === null ? 'no verification' : 'verified artifact'}
        </Chip>
      </div>
    );
  }
  return null;
}

function ToolRow({ call }: { call: ChatToolCall }): ReactElement {
  const [rawOpen, setRawOpen] = useState(false);
  const preview = ToolPreview({ call });
  const tone =
    call.status === 'done' ? 'ok' : call.status === 'error' ? 'danger' : call.status === 'denied' ? 'warn' : 'info';
  return (
    <li className={cx('tool-row', call.status)}>
      <span className={cx('tool-dot', call.status)} aria-hidden="true" />
      <div className="tool-body">
        <div className="tool-head">
          <strong>{humanTool(call.name)}</strong>
          <Chip tone={tone}>{call.status}</Chip>
          {call.durationMs !== undefined ? (
            <span className="muted small">{fmtDuration(call.durationMs)}</span>
          ) : null}
          {call.resultSize !== undefined ? (
            <span className="muted small">{fmtNumber(call.resultSize)} chars</span>
          ) : null}
          <span className="muted small tool-args" title={jsonText(call.arguments)}>
            {argumentSummary(call)}
          </span>
        </div>
        {call.error !== undefined ? <p className="error-text">{call.error}</p> : null}
        {preview}
        <div className="tool-actions">
          <button
            type="button"
            className="link-button"
            aria-expanded={rawOpen}
            onClick={() => setRawOpen((open) => !open)}
          >
            {rawOpen ? 'Hide raw JSON' : 'Raw JSON'}
          </button>
          {call.result !== undefined ? (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                void navigator.clipboard.writeText(jsonText(call.result)).catch(() => undefined);
              }}
            >
              Copy result
            </button>
          ) : null}
          {call.resultTruncated === true ? <Chip tone="warn">preview capped</Chip> : null}
        </div>
        {rawOpen ? (
          <>
            <pre className="mini-json" tabIndex={0}>
              {jsonText(call.arguments)}
            </pre>
            {call.result !== undefined ? (
              <pre className="mini-json" tabIndex={0}>
                {jsonText(call.result)}
              </pre>
            ) : null}
          </>
        ) : null}
      </div>
    </li>
  );
}

function CitationChip({ citation, onOpen }: { citation: ChatCitation; onOpen: (citation: ChatCitation) => void }): ReactElement {
  return (
    <button type="button" className="citation" onClick={() => onOpen(citation)} title={`Open ${citation.kind}: ${citation.ref}`}>
      <span className="citation-kind">{citation.kind}</span>
      <span>{citation.ref.length > 42 ? `${citation.ref.slice(0, 39)}…` : citation.ref}</span>
    </button>
  );
}

function MessageRow({
  message,
  onConfirm,
  onCitation,
  onCopy,
}: {
  message: ChatMessage;
  onConfirm?: (() => void) | undefined;
  onCitation: (citation: ChatCitation) => void;
  onCopy: (message: ChatMessage) => void;
}): ReactElement {
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const failed = message.status === 'failed';
  return (
    <article className={cx('chat-message', message.role, failed && 'failed')} aria-label={`${message.role} message`}>
      <div className="chat-meta">
        <strong>{message.role === 'assistant' ? 'Orchestrator' : message.role === 'user' ? 'You' : 'Tool'}</strong>
        <time dateTime={message.at}>{new Date(message.at).toLocaleTimeString()}</time>
        {message.role === 'assistant' && message.status !== undefined && message.status !== 'done' ? (
          <Chip tone={failed ? 'danger' : message.status === 'waiting-approval' ? 'warn' : 'info'}>
            {failed ? 'failed' : STATUS_TEXT[message.status] ?? message.status}
          </Chip>
        ) : null}
        {message.content !== '' && message.role === 'assistant' ? (
          <button type="button" className="link-button" onClick={() => onCopy(message)}>
            Copy
          </button>
        ) : null}
      </div>
      {message.role === 'assistant' && message.content !== '' ? (
        <>
          <h2 className="visually-hidden">Orchestrator answer</h2>
          <h3 className="visually-hidden">Answer content</h3>
          <Markdown source={message.content} />
        </>
      ) : message.content !== '' ? (
        <p className="chat-text">{message.content}</p>
      ) : null}
      {failed ? (
        <p className="error-text" role="alert">
          {message.error ?? 'This turn failed.'}
        </p>
      ) : null}
      {message.reasoning !== null && message.reasoning !== undefined && message.reasoning !== '' ? (
        <div className="chat-reasoning">
          <button type="button" className="link-button" aria-expanded={reasoningOpen} onClick={() => setReasoningOpen((open) => !open)}>
            {reasoningOpen ? 'Hide reasoning' : 'Show reasoning'}
          </button>
          {reasoningOpen ? <pre className="mini-json" tabIndex={0}>{message.reasoning}</pre> : null}
        </div>
      ) : null}
      {message.citations !== undefined && message.citations.length > 0 ? (
        <div className="chat-citations" aria-label="Citations">
          {message.citations.map((citation) => (
            <CitationChip key={`${citation.kind}:${citation.ref}`} citation={citation} onOpen={onCitation} />
          ))}
        </div>
      ) : null}
      {message.toolCalls !== undefined && message.toolCalls.length > 0 ? (
        <ol className="tool-timeline">
          {message.toolCalls.map((call) => (
            <ToolRow key={call.id} call={call} />
          ))}
        </ol>
      ) : null}
      {message.toolCalls?.some((call) => call.status === 'pending') === true && onConfirm !== undefined ? (
        <Button size="sm" variant="primary" icon="shield" onClick={onConfirm}>
          Review and confirm
        </Button>
      ) : null}
    </article>
  );
}

function downloadTranscript(session: ChatSessionSummary | null, messages: readonly ChatMessage[], format: 'md' | 'json'): void {
  const title = session?.title ?? 'conversation';
  const body =
    format === 'json'
      ? JSON.stringify({ title, exportedAt: new Date().toISOString(), messages }, null, 2)
      : [
          `# ${title}`,
          '',
          `Exported ${new Date().toISOString()}`,
          '',
          ...messages.flatMap((message) => [
            `## ${message.role === 'assistant' ? 'Orchestrator' : message.role === 'user' ? 'You' : message.role} · ${new Date(message.at).toLocaleString()}`,
            '',
            message.content === '' ? '_(no text)_' : message.content,
            ...(message.toolCalls ?? []).flatMap((call) => [
              '',
              `- tool \`${call.name}\` — ${call.status}`,
              ...(call.error !== undefined ? [`  - error: ${call.error}`] : []),
            ]),
            '',
          ]),
        ].join('\n');
  const blob = new Blob([body], { type: format === 'md' ? 'text/markdown' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${title.replace(/[^\w.-]+/g, '-').slice(0, 60) || 'conversation'}.${format}`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function Orchestrator(): ReactElement {
  const settings = useSettings();
  const secrets = useSecretsStatus();
  const status = useServiceStatus();
  const chat = useChat();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [text, setText] = useState(searchParams.get('q') ?? '');
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [search, setSearch] = useState('');
  const control = settings.data?.control;
  const thread = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [atLatest, setAtLatest] = useState(true);
  const busy = chat.send.isPending || chat.confirm.isPending || chat.cancel.isPending || chat.busy;
  const turnStatus = chat.send.isPending ? 'thinking' : chat.status ?? 'idle';
  const currentSession = useMemo(
    () => chat.sessions.find((session) => session.id === chat.conversationId) ?? null,
    [chat.sessions, chat.conversationId],
  );
  const filteredSessions = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (query === '') return chat.sessions;
    return chat.sessions.filter((session) => session.title.toLowerCase().includes(query));
  }, [chat.sessions, search]);

  useEffect(() => {
    if (follow.current && thread.current !== null && (chat.messages.length > 0 || optimistic !== null)) {
      thread.current.scrollTop = thread.current.scrollHeight;
    }
  }, [chat.messages, busy, optimistic]);

  useEffect(() => {
    const question = searchParams.get('q');
    if (question !== null && question !== '') {
      setText(question);
    }
  }, [searchParams]);

  const canChat =
    control !== undefined &&
    control.model.baseUrl !== '' &&
    control.model.model !== '' &&
    (secrets.data?.modelApiKey === true ||
      (control.model.provider.toLowerCase() === 'openai' && secrets.data?.openaiApiKey === true) ||
      (control.model.provider.toLowerCase() === 'anthropic' && secrets.data?.anthropicApiKey === true) ||
      (control.model.provider.toLowerCase() === 'google' && secrets.data?.googleApiKey === true));

  const submit = (): void => {
    const message = text.trim();
    if (!canChat || chat.loading || message === '' || chat.pending !== null || chat.send.isPending || chat.confirm.isPending) {
      return;
    }
    setOptimistic(message);
    setText('');
    chat.send.mutate(
      {
        text: message,
        ...(control?.activeProjectId === null || control?.activeProjectId === undefined
          ? {}
          : { projectId: control.activeProjectId }),
      },
      {
        onSuccess: () => setOptimistic(null),
        onError: () => {
          setOptimistic(null);
          setText((current) => (current === '' ? message : current));
        },
      },
    );
  };

  const openCitation = (citation: ChatCitation): void => {
    if (citation.kind === 'run') {
      void navigate(`/runs/${encodeURIComponent(citation.ref)}`);
      return;
    }
    void navigate(`/reference?q=${encodeURIComponent(citation.ref)}`);
  };

  const jump = (): void => {
    follow.current = true;
    setAtLatest(true);
    if (thread.current !== null) thread.current.scrollTop = thread.current.scrollHeight;
  };

  return (
    <Page
      title="Orchestrator"
      description="Ask about runs, artifacts, costs, endpoints and decisions. Mutating tools pause for your approval; keys are never sent to the model."
      actions={
        <>
          <Button
            icon="plus"
            variant="primary"
            disabled={chat.loading || busy}
            onClick={() => {
              chat.reset.mutate(chat.conversationId ?? undefined);
            }}
          >
            New conversation
          </Button>
          <Button icon="terminal" variant="ghost" onClick={() => void navigate('/reference')}>
            Reference
          </Button>
        </>
      }
    >
      {!canChat ? (
        <InlineNote tone="warn">
          Chat needs an OpenAI-compatible model base URL, model name and a model key. Set them in{' '}
          <a href="#/settings">Control settings → Providers</a>. Keys stay in the OS keychain (or this
          session when no keychain is available) and are never shown to the model.
        </InlineNote>
      ) : status !== null && (status.api !== 'running' || status.worker !== 'running') ? (
        <InlineNote tone="info">
          The local stack is not fully running. Chat can still read recorded state; tools that need the API
          may fail until you start services from the service pill in the top bar.
        </InlineNote>
      ) : null}

      <div className="chat-shell">
        <aside className="chat-sessions" aria-label="Conversations">
          <div className="chat-sessions-head">
            <strong>Conversations</strong>
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              aria-label="New conversation"
              disabled={chat.loading || busy}
              onClick={() => chat.reset.mutate(chat.conversationId ?? undefined)}
            >
              New
            </Button>
          </div>
          <Input
            aria-label="Search conversations"
            placeholder="Search…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <ul className="chat-session-list">
            {filteredSessions.length === 0 ? (
              <li className="muted small">No conversations match.</li>
            ) : (
              filteredSessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    className={cx('chat-session', session.id === chat.conversationId && 'active')}
                    onClick={() => chat.openSession.mutate(session.id)}
                    disabled={busy}
                    title={session.title}
                  >
                    <span className="chat-session-title">{session.title}</span>
                    <span className="muted small">
                      {fmtNumber(session.messageCount)} messages
                      {session.hasPending ? ' · needs review' : ''}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
          {currentSession !== null ? (
            <div className="chat-session-actions">
              <Button
                size="sm"
                variant="ghost"
                icon="edit"
                onClick={() => {
                  setRenameValue(currentSession.title);
                  setRenameOpen(true);
                }}
              >
                Rename
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                disabled={busy || currentSession.hasPending}
                onClick={() => setDeleteOpen(true)}
              >
                Delete
              </Button>
            </div>
          ) : null}
          <div className="chat-export">
            <Button
              size="sm"
              variant="ghost"
              icon="copy"
              disabled={chat.messages.length === 0}
              onClick={() => downloadTranscript(currentSession, chat.messages, 'md')}
            >
              Export Markdown
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon="code"
              disabled={chat.messages.length === 0}
              onClick={() => downloadTranscript(currentSession, chat.messages, 'json')}
            >
              Export JSON
            </Button>
          </div>
        </aside>

        <Card className="chat-card">
          <div className="chat-thread-head">
            <div className="stack tight">
              <strong>{currentSession?.title ?? 'Conversation'}</strong>
              <span className="muted small">
                {control?.model.model || 'Configure a model to begin'}
                {currentSession?.projectId !== null && currentSession?.projectId !== undefined
                  ? ' · project-bound'
                  : ''}
              </span>
            </div>
            <Chip tone={!canChat ? 'warn' : chat.pending !== null ? 'warn' : busy ? 'info' : 'ok'}>
              {!canChat ? 'Set up model' : STATUS_TEXT[turnStatus] ?? turnStatus}
            </Chip>
          </div>

          <div className="chat-thread-wrap">
            <div
              ref={thread}
              onScroll={() => {
                const node = thread.current;
                if (node === null) return;
                const near = node.scrollHeight - node.scrollTop - node.clientHeight < 72;
                follow.current = near;
                setAtLatest(near);
              }}
              className="chat-messages"
              role="log"
              aria-label="Orchestrator conversation"
              aria-busy={busy || chat.loading}
            >
              {chat.loading ? (
                <Skeleton lines={4} label="Restoring conversation" />
              ) : chat.messages.length === 0 && optimistic === null ? (
                <EmptyState
                  icon="sparkles"
                  title="Ask the orchestrator"
                  body="Read runs, context, costs and decisions. Mutations wait for your confirmation."
                  actions={
                    <div className="chat-suggestions">
                      {[
                        'What is the state of the active project?',
                        'Which approvals are waiting, and what do they authorize?',
                        'What did the latest run cost, and which stage spent the most?',
                        'Show me the plan and selected context of the latest run.',
                      ].map((prompt) => (
                        <button key={prompt} type="button" className="chat-suggestion" onClick={() => setText(prompt)}>
                          {prompt}
                        </button>
                      ))}
                    </div>
                  }
                />
              ) : (
                <>
                  {chat.messages.map((message) => (
                    <MessageRow
                      key={message.id}
                      message={message}
                      onCitation={openCitation}
                      onCopy={(entry) => {
                        void navigator.clipboard.writeText(entry.content).catch(() => undefined);
                      }}
                      onConfirm={
                        message.toolCalls?.some((call) => call.status === 'pending') === true
                          ? () => setConfirmOpen(true)
                          : undefined
                      }
                    />
                  ))}
                  {optimistic !== null ? (
                    <article className="chat-message user optimistic" aria-label="You, sending">
                      <div className="chat-meta">
                        <strong>You</strong>
                        <span className="muted small">sending…</span>
                      </div>
                      <p className="chat-text">{optimistic}</p>
                    </article>
                  ) : null}
                </>
              )}
            </div>
            {!atLatest && chat.messages.length > 0 ? (
              <button type="button" className="jump-latest" onClick={jump}>
                Jump to latest
              </button>
            ) : null}
          </div>

          <div className="chat-status-bar" role="status" aria-live="polite">
            <span className={cx('dot', busy ? 'ok' : chat.error !== null ? 'danger' : '')} aria-hidden="true" />
            <span>
              {chat.pending !== null
                ? `${String(chat.pending.toolCalls.length)} tool call${chat.pending.toolCalls.length === 1 ? '' : 's'} waiting for your review.`
                : chat.cancel.isPending
                  ? 'Cancelling…'
                  : busy
                    ? chat.confirm.isPending
                      ? 'Applying your decision…'
                      : 'The orchestrator is working…'
                    : chat.error !== null
                      ? chat.error
                      : 'Read tools run automatically; mutations wait for your confirmation.'}
            </span>
            {busy ? (
              <Button
                size="sm"
                variant="ghost"
                icon="x"
                loading={chat.cancel.isPending}
                onClick={() => {
                  if (chat.conversationId !== null) chat.cancel.mutate(chat.conversationId);
                }}
              >
                Stop
              </Button>
            ) : chat.pending !== null ? (
              <Button size="sm" variant="primary" icon="shield" onClick={() => setConfirmOpen(true)}>
                Review tools
              </Button>
            ) : null}
          </div>

          <div className="chat-composer">
            <Field label="Message" hint="Ctrl/Cmd+Enter sends.">
              {(props) => (
                <Textarea
                  {...props}
                  rows={2}
                  value={text}
                  disabled={chat.pending !== null || busy}
                  placeholder="What is the state of the active project, and which approvals are waiting?"
                  onChange={(event) => setText(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                      event.preventDefault();
                      submit();
                    }
                  }}
                />
              )}
            </Field>
            <div className="chat-send-row">
              <Button
                variant="primary"
                icon="play"
                loading={chat.send.isPending}
                disabled={chat.loading || chat.confirm.isPending || !canChat || text.trim() === '' || chat.pending !== null}
                onClick={submit}
              >
                Send
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <Dialog
        open={confirmOpen && chat.pending !== null}
        title="Confirm tool calls"
        description="These actions change local state. Read the exact arguments before approving."
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={chat.confirm.isPending}
              onClick={() => {
                setConfirmOpen(false);
                if (chat.pending !== null) {
                  chat.confirm.mutate({ conversationId: chat.pending.conversationId, approved: false });
                }
              }}
            >
              Decline
            </Button>
            <Button
              variant="primary"
              loading={chat.confirm.isPending}
              onClick={() => {
                setConfirmOpen(false);
                if (chat.pending !== null) {
                  chat.confirm.mutate({ conversationId: chat.pending.conversationId, approved: true });
                }
              }}
            >
              Approve and continue
            </Button>
          </>
        }
      >
        <ol className="tool-timeline">
          {(chat.pending?.toolCalls ?? []).map((call) => (
            <ToolRow key={call.id} call={call} />
          ))}
        </ol>
      </Dialog>

      <Dialog
        open={renameOpen}
        title="Rename conversation"
        onClose={() => setRenameOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenameOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={chat.renameSession.isPending}
              disabled={renameValue.trim() === ''}
              onClick={() => {
                if (chat.conversationId !== null) {
                  chat.renameSession.mutate(
                    { id: chat.conversationId, title: renameValue },
                    { onSuccess: () => setRenameOpen(false) },
                  );
                }
              }}
            >
              Save title
            </Button>
          </>
        }
      >
        <Field label="Title">
          {(props) => (
            <Input
              {...props}
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              maxLength={120}
            />
          )}
        </Field>
      </Dialog>

      <Dialog
        open={deleteOpen}
        title="Delete this conversation?"
        description="The transcript is removed from this app. Recorded runs and project files are untouched."
        onClose={() => setDeleteOpen(false)}
        footer={
          <>
            <Button variant="danger" loading={chat.removeSession.isPending} onClick={() => {
              if (chat.conversationId !== null) {
                chat.removeSession.mutate(chat.conversationId, { onSuccess: () => setDeleteOpen(false) });
              }
            }}>
              Delete conversation
            </Button>
            <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
              Keep it
            </Button>
          </>
        }
      >
        <p className="muted small">{currentSession?.title}</p>
      </Dialog>
    </Page>
  );
}
