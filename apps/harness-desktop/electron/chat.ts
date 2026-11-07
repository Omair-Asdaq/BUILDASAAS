import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  AgentTaskSchema,
  CreateRunBodySchema,
  ResearchRequestSchema,
  SOURCE_CATEGORIES,
  agentPathStages,
  productStages,
  researchStages,
} from '@buildasaas/contracts';
import type { RunStatus } from '@buildasaas/contracts';

import type {
  ChatCitation,
  ChatConfirmRequest,
  ChatMessage,
  ChatSendRequest,
  ChatSessionSummary,
  ChatToolCall,
  ChatTurnResult,
  ChatTurnStatus,
  ProjectRun,
  ReferenceEntry,
} from '../shared/ipc.js';
import type { ControlService } from './control.js';
import type { ProjectStore } from './projects.js';
import { loadArtifacts } from './artifacts.js';
import { buildReference } from './reference.js';
import type { SecretStore } from './secrets.js';
import type { ServiceManager } from './services.js';
import type { SettingsStore } from './settings.js';

interface RawToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type ModelMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string;
      /** Replayed verbatim: a reasoning model rejects a history that drops it. */
      reasoning_content?: string;
      tool_calls?: RawToolCall[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

interface Pending {
  messageId: string;
  calls: ChatToolCall[];
  raw: RawToolCall[];
}

interface ChatSession {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  modelMessages: ModelMessage[];
  pending: Pending | null;
}

interface Index {
  activeId: string | null;
  sessions: ChatSessionSummary[];
}

interface Completion {
  content: string;
  reasoning: string | null;
  toolCalls: RawToolCall[];
}

const MAX_TOOL_ROUNDS = 8;
/** What the model may receive for one tool result. */
const MAX_MODEL_TOOL_CHARS = 18_000;
/** What a chat row may carry; larger results stay collapsed behind a preview. */
const MAX_UI_TOOL_CHARS = 32_000;
const MUTATING = new Set([
  'create_run',
  'decide_approval',
  'set_kill_switch',
  'ack_alert',
  'set_budget',
  'promote_run',
  'start_services',
  'stop_services',
]);

const CITATION = /\[(endpoint|decision|run|doc|gate):([^\]\n]{1,240})\]/g;

const TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'get_service_status',
      description: 'Read whether the local API, worker and Docker are running.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_projects',
      description: 'List local BUILDASAAS projects and which one is active.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_runs',
      description: 'List recorded control-plane runs, newest first.',
      parameters: {
        type: 'object',
        properties: { status: { type: 'string' } },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_run',
      description: 'Read one run record by runId.',
      parameters: {
        type: 'object',
        properties: { runId: { type: 'string' } },
        required: ['runId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_run_events',
      description: 'Read the timeline events for a run.',
      parameters: {
        type: 'object',
        properties: { runId: { type: 'string' } },
        required: ['runId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_run_artifacts',
      description:
        'Read a summary of a run\'s plan, builds, verification, context manifests and workspace files (file contents are not included).',
      parameters: {
        type: 'object',
        properties: { projectId: { type: 'string' }, runId: { type: 'string' } },
        required: ['runId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_approvals',
      description: 'List approvals waiting for a human decision.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_project_runs',
      description: 'List the runs recorded for a project.',
      parameters: {
        type: 'object',
        properties: { projectId: { type: 'string' } },
        required: ['projectId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'search_reference',
      description: 'Search the BUILDASAAS API endpoint catalog and ADR decisions.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_costs',
      description: 'Read the configured model cost cap, per-run budget and recent run spend.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'create_run',
      description:
        'Create a run in the active project. mode task needs a task; research/product need goal, market and sources.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string' },
          mode: { type: 'string', enum: ['task', 'research', 'product'] },
          task: { type: 'string' },
          goal: { type: 'string' },
          market: { type: 'string' },
          geography: { type: 'array', items: { type: 'string' } },
          sources: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                url: { type: 'string' },
                category: { type: 'string', enum: SOURCE_CATEGORIES as unknown as string[] },
              },
              required: ['url', 'category'],
              additionalProperties: false,
            },
          },
        },
        required: ['mode'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'promote_run',
      description: 'Copy a finished, succeeded run workspace into its project root and commit it.',
      parameters: {
        type: 'object',
        properties: {
          projectId: { type: 'string' },
          runId: { type: 'string' },
          overwrite: { type: 'boolean' },
        },
        required: ['runId'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'decide_approval',
      description: 'Approve or deny a pending approval. A denial needs a rationale.',
      parameters: {
        type: 'object',
        properties: {
          approvalId: { type: 'string' },
          outcome: { type: 'string', enum: ['approved', 'denied'] },
          rationale: { type: 'string' },
        },
        required: ['approvalId', 'outcome'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_kill_switch',
      description: 'Engage or release a global, product or agent kill switch.',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['global', 'product', 'agent'] },
          scopeRef: { type: ['string', 'null'] },
          enabled: { type: 'boolean' },
          reason: { type: 'string' },
        },
        required: ['scope', 'enabled', 'reason'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'ack_alert',
      description: 'Acknowledge an alert by sequence number.',
      parameters: {
        type: 'object',
        properties: { seq: { type: 'number' } },
        required: ['seq'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'set_budget',
      description: 'Set the model cost cap and/or the per-run USD budget in the local worker settings.',
      parameters: {
        type: 'object',
        properties: {
          costCapUsd: { type: ['number', 'null'] },
          runBudgetUsd: { type: ['number', 'null'] },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'start_services',
      description: 'Start Docker Postgres/Redis, the local API and the worker.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function' as const,
    function: {
      name: 'stop_services',
      description: 'Stop the local API and worker processes.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
];

function optionalString(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function stringArg(args: Record<string, unknown>, name: string): string {
  const value = optionalString(args, name);
  if (value === undefined) {
    const problem = args.__invalidArguments;
    if (typeof problem === 'string') {
      throw new Error(`could not read the tool arguments: ${problem}`);
    }
    throw new Error(`'${name}' is required`);
  }
  return value;
}

/** `{ok:true}` for readable JSON; the raw text is kept so the tool row can explain itself. */
function readToolArguments(raw: string): { args: Record<string, unknown>; error: string | null } {
  if (raw.trim() === '') {
    return { args: {}, error: null };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { args: {}, error: 'the arguments were not a JSON object' };
    }
    return { args: parsed as Record<string, unknown>, error: null };
  } catch (error) {
    return { args: {}, error: `the arguments were not valid JSON (${(error as Error).message})` };
  }
}

function jsonText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return String(value);
  }
}

/**
 * The model copy: never a truncated JSON document. A large value becomes one valid JSON object whose
 * `preview` is a plain string, so the next request can always parse the history.
 */
export function clipForModel(value: unknown, limit = MAX_MODEL_TOOL_CHARS): string {
  const text = jsonText(value);
  if (text.length <= limit) {
    return text;
  }
  return JSON.stringify({
    truncated: true,
    fullCharacters: text.length,
    note: 'This result was too large to include in full. Narrow the request instead of repeating it.',
    preview: text.slice(0, Math.max(0, limit - 400)),
  });
}

/** The UI copy: a bounded value plus a marker, so a bubble never carries a whole repository. */
export function capForUi(value: unknown, limit = MAX_UI_TOOL_CHARS): {
  result: unknown;
  truncated: boolean;
  size: number;
} {
  const text = jsonText(value);
  if (text.length <= limit) {
    return { result: value, truncated: false, size: text.length };
  }
  return {
    result: {
      truncated: true,
      fullCharacters: text.length,
      preview: text.slice(0, limit),
    },
    truncated: true,
    size: text.length,
  };
}

/** `[endpoint:GET /api/runs]`, `[decision:0007-…]`, `[run:<id>]` and friends become chips. */
export function extractCitations(content: string): ChatCitation[] {
  const found = new Map<string, ChatCitation>();
  for (const match of content.matchAll(CITATION)) {
    const kind = match[1] as ChatCitation['kind'];
    const ref = (match[2] ?? '').trim();
    if (ref === '') {
      continue;
    }
    const key = `${kind}:${ref}`;
    if (!found.has(key)) {
      found.set(key, { kind, ref, label: ref });
    }
  }
  return [...found.values()];
}

/**
 * The API root is host + prefix (Command Code: https://api.commandcode.ai/provider); the OpenAI
 * wire lives at /v1/chat/completions. A root that already carries /v1 is not doubled, and a full
 * route is accepted as written.
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (base.endsWith('/chat/completions')) {
    return base;
  }
  return base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
}

/**
 * Families that reject `temperature` and require `max_completion_tokens`. The check is by declared
 * family first and model id second, so an OpenAI-compatible route with an unusual base URL is not
 * sent the wrong shape.
 */
export function requestParameters(model: string, family: string, maxTokens: number): {
  temperature?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
} {
  const probe = `${family} ${model}`.toLowerCase();
  const reasoning = /(^|[\s/-])(o1|o3|o4|gpt-5)|reason/i.test(probe);
  const tokens = Math.max(1, Math.round(maxTokens));
  return reasoning ? { max_completion_tokens: tokens } : { temperature: 0.2, max_tokens: tokens };
}

function friendlyProviderError(status: number, detail: string, model: string): string {
  if (status === 401 || status === 403) {
    return `The provider rejected this key (HTTP ${String(status)}). Check the key for this route in Settings → Providers. Provider said: ${detail}`;
  }
  if (status === 404) {
    return `The provider has no route '${model}' at this base URL (HTTP 404). Check the Base URL and the model name. Provider said: ${detail}`;
  }
  if (status === 429) {
    return `The provider is rate-limiting this route (HTTP 429). Wait a moment, then retry. Provider said: ${detail}`;
  }
  if (/reasoning_content/i.test(detail)) {
    return `This model requires the reasoning of earlier assistant turns to be replayed. This conversation predates that storage, so start a new conversation; new turns keep it. Provider detail: ${detail}`;
  }
  return `The provider refused the request (HTTP ${String(status)}): ${detail}`;
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= 60 ? clean : `${clean.slice(0, 57)}…`;
}

function riskOf(name: string): 'read' | 'mutate' {
  return MUTATING.has(name) ? 'mutate' : 'read';
}

/**
 * A tool-driven orchestrator chat with local, app-owned sessions. Every turn is serialised in main;
 * the model never receives a key and never writes a secret. Tool results are capped on both sides of
 * the wire, failed turns keep the operator's message, and a turn that is cancelled says so.
 */
export class ChatService {
  private store = new Map<string, ChatSession>();
  private activeId: string | null = null;
  private active: { sessionId: string; controller: AbortController } | null = null;
  private cancelRequested = false;

  constructor(
    private readonly deps: {
      settings: SettingsStore;
      secrets: SecretStore;
      control: ControlService;
      services: ServiceManager;
      projects: ProjectStore;
      dir: string;
      legacyFile?: string | undefined;
    },
  ) {
    this.loadAll();
  }

  // ---- sessions -------------------------------------------------------------------------------

  sessions(): ChatSessionSummary[] {
    return [...this.store.values()]
      .sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1))
      .map((session) => this.summaryOf(session));
  }

  snapshot(conversationId?: string): ChatTurnResult {
    const session = conversationId === undefined ? this.current() : this.store.get(conversationId);
    if (session === undefined) {
      throw new Error(`conversation '${String(conversationId)}' does not exist`);
    }
    return {
      conversationId: session.id,
      messages: session.messages.map((message) => ({ ...message })),
      pending:
        session.pending === null
          ? null
          : { conversationId: session.id, toolCalls: session.pending.calls.map((call) => ({ ...call })) },
      error: null,
      busy: this.active !== null && this.active.sessionId === session.id,
      status: this.turnStatus(session),
    };
  }

  /** The visible messages of one conversation (the active one by default). */
  history(conversationId?: string): ChatMessage[] {
    return this.snapshot(conversationId).messages;
  }

  /** A turn's own result: it is finished even though the loop is still unwinding. */
  private finished(session: ChatSession): ChatTurnResult {
    const snap = this.snapshot(session.id);
    return {
      ...snap,
      busy: false,
      status: session.pending === null ? 'done' : 'waiting-approval',
    };
  }

  reset(conversationId?: string): ChatTurnResult {
    const target = conversationId === undefined ? this.current() : this.store.get(conversationId);
    if (target !== undefined) {
      if (target.pending !== null) {
        throw new Error(
          'this conversation has a tool call waiting for your decision; approve or decline it before starting over',
        );
      }
      if (this.active !== null && this.active.sessionId === target.id) {
        throw new Error('this conversation is still answering; cancel the turn before starting over');
      }
    }
    const session = this.fresh();
    this.store.set(session.id, session);
    this.activeId = session.id;
    this.persistIndex();
    this.persist(session);
    return this.snapshot(session.id);
  }

  openSession(conversationId: string): ChatTurnResult {
    if (!this.store.has(conversationId)) {
      throw new Error(`conversation '${conversationId}' does not exist`);
    }
    this.activeId = conversationId;
    this.persistIndex();
    return this.snapshot(conversationId);
  }

  renameSession(conversationId: string, title: string): ChatSessionSummary[] {
    const session = this.requireSession(conversationId);
    const next = title.trim();
    if (next === '') {
      throw new Error('a conversation title cannot be empty');
    }
    session.title = next.slice(0, 120);
    session.updatedAt = new Date().toISOString();
    this.persist(session);
    return this.sessions();
  }

  removeSession(conversationId: string): ChatSessionSummary[] {
    const session = this.requireSession(conversationId);
    if (session.pending !== null) {
      throw new Error(
        'this conversation has a tool call waiting for your decision; approve or decline it before deleting it',
      );
    }
    if (this.active !== null && this.active.sessionId === session.id) {
      throw new Error('this conversation is still answering; cancel the turn before deleting it');
    }
    this.store.delete(session.id);
    rmSync(this.sessionFile(session.id), { force: true });
    if (this.activeId === session.id) {
      this.activeId = this.sessions()[0]?.id ?? null;
    }
    this.persistIndex();
    return this.sessions();
  }

  // ---- turns ----------------------------------------------------------------------------------

  async send(request: ChatSendRequest): Promise<ChatTurnResult> {
    if (this.active !== null) {
      throw new Error('a turn is already running; wait for it to finish or cancel it');
    }
    const text = request.text.trim();
    if (text === '') {
      throw new Error('a message is required');
    }
    const session = this.sessionForSend(request);
    if (session.pending !== null) {
      throw new Error('finish or decline the pending tool call before sending another message');
    }
    const requestedProject = request.projectId ?? null;
    if (session.projectId !== null && requestedProject !== null && session.projectId !== requestedProject) {
      throw new Error(
        'this conversation is bound to another project; start a new conversation to work in a different project',
      );
    }
    if (session.projectId === null) {
      session.projectId =
        requestedProject ?? this.deps.projects.active()?.id ?? this.deps.settings.get().control.activeProjectId;
    }
    if (session.title === 'New conversation') {
      session.title = titleFrom(text);
    }
    const turnId = randomUUID();
    session.messages.push({
      id: randomUUID(),
      role: 'user',
      content: text,
      at: new Date().toISOString(),
      status: 'done',
      turnId,
      projectId: session.projectId,
    });
    session.modelMessages.push({ role: 'user', content: text });
    session.updatedAt = new Date().toISOString();
    this.persist(session);
    try {
      return await this.continueTurn(session, turnId);
    } catch (error) {
      this.recordFailure(session, turnId, error);
      throw error;
    }
  }

  async confirm(request: ChatConfirmRequest): Promise<ChatTurnResult> {
    const session = this.store.get(request.conversationId);
    if (session === undefined || session.id !== request.conversationId) {
      throw new Error('this confirmation belongs to another conversation');
    }
    if (this.active !== null) {
      throw new Error('a turn is already running; wait for it to finish or cancel it');
    }
    const pending = session.pending;
    if (pending === null) {
      throw new Error('there is no pending tool call');
    }
    const assistantMessage = session.messages.find((message) => message.id === pending.messageId);
    for (const call of pending.calls) {
      if (request.approved) {
        call.status = 'running';
      } else {
        call.status = 'denied';
        call.error = 'the operator declined this tool call';
      }
    }
    if (assistantMessage !== undefined) {
      assistantMessage.toolCalls = pending.calls;
      assistantMessage.status = request.approved ? 'tool-running' : 'done';
    }
    session.pending = null;
    // Durably consume approval before an effect; a crash must never restore it for replay.
    this.persist(session);
    for (const raw of pending.raw) {
      const call = pending.calls.find((entry) => entry.id === raw.id);
      if (call === undefined) {
        continue;
      }
      if (request.approved) {
        const started = Date.now();
        try {
          const value = await this.executeTool(call.name, call.arguments);
          const capped = capForUi(value);
          call.status = 'done';
          call.result = capped.result;
          if (capped.truncated) {
            call.resultTruncated = true;
          }
          call.resultSize = capped.size;
          call.durationMs = Date.now() - started;
          session.modelMessages.push({ role: 'tool', tool_call_id: raw.id, content: clipForModel(value) });
        } catch (error) {
          call.status = 'error';
          call.error = error instanceof Error ? error.message : String(error);
          session.modelMessages.push({
            role: 'tool',
            tool_call_id: raw.id,
            content: clipForModel({ error: call.error }),
          });
        }
      } else {
        session.modelMessages.push({
          role: 'tool',
          tool_call_id: raw.id,
          content: clipForModel({ error: 'the operator declined this tool call' }),
        });
      }
    }
    session.updatedAt = new Date().toISOString();
    this.persist(session);
    const turnId = assistantMessage?.turnId ?? randomUUID();
    try {
      return await this.continueTurn(session, turnId);
    } catch (error) {
      this.recordFailure(session, turnId, error);
      throw error;
    }
  }

  /** Abort the running turn. The turn itself records the failure; this returns the current state. */
  cancel(conversationId: string): ChatTurnResult {
    const session = this.requireSession(conversationId);
    if (this.active === null || this.active.sessionId !== session.id) {
      return this.snapshot(session.id);
    }
    this.cancelRequested = true;
    this.active.controller.abort();
    return this.snapshot(session.id);
  }

  private async continueTurn(session: ChatSession, turnId: string): Promise<ChatTurnResult> {
    const controller = new AbortController();
    this.active = { sessionId: session.id, controller };
    this.cancelRequested = false;
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const completion = await this.complete(session, controller.signal);
        if (completion.toolCalls.length === 0) {
          const content = completion.content.trim();
          if (content !== '') {
            session.messages.push({
              id: randomUUID(),
              role: 'assistant',
              content,
              at: new Date().toISOString(),
              status: 'done',
              citations: extractCitations(content),
              ...(completion.reasoning === null ? {} : { reasoning: completion.reasoning }),
              turnId,
            });
            session.modelMessages.push({
              role: 'assistant',
              content,
              ...(completion.reasoning === null ? {} : { reasoning_content: completion.reasoning }),
            });
          }
          session.updatedAt = new Date().toISOString();
          this.persist(session);
          return this.finished(session);
        }

        const calls: ChatToolCall[] = completion.toolCalls.map((raw) => {
          const read = readToolArguments(raw.function.arguments);
          const call: ChatToolCall = {
            id: raw.id,
            name: raw.function.name,
            arguments: read.args,
            risk: riskOf(raw.function.name),
            status: read.error === null ? 'pending' : 'error',
          };
          if (read.error !== null) {
            call.error = `invalid arguments: ${read.error}`;
          }
          return call;
        });
        const messageId = randomUUID();
        session.messages.push({
          id: messageId,
          role: 'assistant',
          content: completion.content.trim(),
          at: new Date().toISOString(),
          status: 'tool-running',
          toolCalls: calls,
          ...(completion.reasoning === null ? {} : { reasoning: completion.reasoning }),
          turnId,
          projectId: session.projectId,
        });
        session.modelMessages.push({
          role: 'assistant',
          content: completion.content,
          ...(completion.reasoning === null ? {} : { reasoning_content: completion.reasoning }),
          tool_calls: completion.toolCalls,
        });

        // Every call gets exactly one tool message; an unreadable call gets its own error result.
        for (const raw of completion.toolCalls) {
          const call = calls.find((entry) => entry.id === raw.id);
          if (call === undefined) {
            continue;
          }
          if (call.status === 'error') {
            session.modelMessages.push({
              role: 'tool',
              tool_call_id: raw.id,
              content: clipForModel({ error: call.error }),
            });
          }
        }

        const executable = calls.filter((call) => call.status === 'pending');
        const needsConfirmation =
          this.deps.settings.get().control.chatConfirmMutating &&
          executable.some((call) => call.risk === 'mutate');
        if (needsConfirmation) {
          session.pending = {
            messageId,
            calls,
            raw: completion.toolCalls.filter((raw) => executable.some((call) => call.id === raw.id)),
          };
          const assistant = session.messages.find((entry) => entry.id === messageId);
          if (assistant !== undefined) {
            assistant.status = 'waiting-approval';
          }
          session.updatedAt = new Date().toISOString();
          this.persist(session);
          return this.finished(session);
        }

        session.updatedAt = new Date().toISOString();
        this.persist(session);
        for (const raw of completion.toolCalls) {
          const call = calls.find((entry) => entry.id === raw.id);
          if (call === undefined || call.status !== 'pending') {
            continue;
          }
          call.status = 'running';
          const started = Date.now();
          try {
            const value = await this.executeTool(call.name, call.arguments);
            const capped = capForUi(value);
            call.status = 'done';
            call.result = capped.result;
            if (capped.truncated) {
              call.resultTruncated = true;
            }
            call.resultSize = capped.size;
            call.durationMs = Date.now() - started;
            session.modelMessages.push({ role: 'tool', tool_call_id: raw.id, content: clipForModel(value) });
          } catch (error) {
            call.status = 'error';
            call.error = error instanceof Error ? error.message : String(error);
            call.durationMs = Date.now() - started;
            session.modelMessages.push({
              role: 'tool',
              tool_call_id: raw.id,
              content: clipForModel({ error: call.error }),
            });
          }
          this.persist(session);
        }
        const message = session.messages.find((entry) => entry.id === messageId);
        if (message !== undefined) {
          message.status = 'done';
        }
        this.persist(session);
      }
      const failure = 'the orchestrator used too many tool rounds; the last answer is still shown';
      this.recordFailure(session, turnId, new Error(failure));
      return { ...this.finished(session), error: failure };
    } catch (error) {
      const message = this.describeFailure(error);
      this.recordFailure(session, turnId, error);
      return { ...this.finished(session), error: message, status: 'failed' };
    } finally {
      this.active = null;
      this.cancelRequested = false;
    }
  }

  private describeFailure(error: unknown): string {
    if (this.cancelRequested || (error instanceof Error && error.name === 'AbortError')) {
      return 'This turn was cancelled.';
    }
    return error instanceof Error ? error.message : String(error);
  }

  private recordFailure(session: ChatSession, turnId: string, error: unknown): void {
    const cancelled = this.cancelRequested || (error instanceof Error && error.name === 'AbortError');
    const message = cancelled
      ? 'Turn cancelled by the operator.'
      : error instanceof Error
        ? error.message
        : String(error);
    session.messages.push({
      id: randomUUID(),
      role: 'assistant',
      content: '',
      at: new Date().toISOString(),
      status: 'failed',
      error: message,
      turnId,
    });
    session.updatedAt = new Date().toISOString();
    this.persist(session);
  }

  /** A failed turn keeps the operator's message; the reply above it records why. */
  private turnStatus(session: ChatSession): ChatTurnStatus {
    if (session.pending !== null) {
      return 'waiting-approval';
    }
    if (this.active !== null && this.active.sessionId === session.id) {
      return 'thinking';
    }
    const last = session.messages[session.messages.length - 1];
    if (last === undefined) {
      return 'idle';
    }
    return last.status === 'failed' ? 'failed' : 'done';
  }

  // ---- model ----------------------------------------------------------------------------------

  private async complete(session: ChatSession, signal: AbortSignal): Promise<Completion> {
    const control = this.deps.settings.get().control;
    const key = this.keyFor(control.model.provider);
    if (key === null) {
      throw new Error('no model key is configured; add one in Settings → Providers');
    }
    if (control.model.baseUrl === '' || control.model.model === '') {
      throw new Error('no model base URL/name is configured; add them in Settings → Providers');
    }
    const url = chatCompletionsUrl(control.model.baseUrl);
    const timeout = AbortSignal.timeout(120_000);
    const response = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.any([signal, timeout]),
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: control.model.model,
        messages: [{ role: 'system', content: this.systemPrompt(session) }, ...session.modelMessages],
        tools: TOOL_DEFINITIONS,
        tool_choice: 'auto',
        ...requestParameters(control.model.model, control.model.family, control.maxTokens),
      }),
    });
    const payload = (await response.json().catch(() => null)) as
      | {
          error?: { message?: string } | string;
          choices?: {
            message?: {
              content?: string | null;
              reasoning_content?: string | null;
              reasoning?: string | null;
              tool_calls?: unknown[];
            };
          }[];
        }
      | null;
    if (!response.ok) {
      const detail =
        typeof payload?.error === 'string'
          ? payload.error
          : payload?.error?.message ?? `the model answered HTTP ${String(response.status)}`;
      throw new Error(friendlyProviderError(response.status, detail, control.model.model));
    }
    const message = payload?.choices?.[0]?.message;
    const rawCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const seen = new Set<string>();
    const toolCalls: RawToolCall[] = rawCalls
      .map((entry) => entry as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } })
      .filter(
        (entry): entry is { id: string; type: 'function'; function: { name: string; arguments: string } } =>
          typeof entry.id === 'string' &&
          typeof entry.function?.name === 'string' &&
          typeof entry.function.arguments === 'string',
      )
      .map((entry) => {
        // A reused id would make two tool messages indistinguishable; give the second call a new one.
        const id = seen.has(entry.id) ? `${entry.id}-${randomUUID().slice(0, 8)}` : entry.id;
        seen.add(id);
        return {
          id,
          type: 'function' as const,
          function: { name: entry.function.name, arguments: entry.function.arguments },
        };
      });
    return {
      content: typeof message?.content === 'string' ? message.content : '',
      reasoning:
        typeof message?.reasoning_content === 'string'
          ? message.reasoning_content
          : typeof message?.reasoning === 'string'
            ? message.reasoning
            : null,
      toolCalls,
    };
  }

  private systemPrompt(session: ChatSession): string {
    const settings = this.deps.settings.get();
    const projects = this.deps.projects.list();
    const projectId = session.projectId ?? settings.control.activeProjectId;
    const active = projects.find((project) => project.id === projectId) ?? null;
    const root = settings.repoRoot;
    const references = root === null ? [] : buildReference(root).slice(0, 60);
    const catalog = references
      .map((entry: ReferenceEntry) => `- [${entry.kind}] ${entry.title} — ${entry.body.slice(0, 240)} (cite: ${entry.citation})`)
      .join('\n');
    return [
      'You are the BUILDASAAS orchestrator inside a local desktop control plane.',
      'You can read runs, events, approvals, artifacts, projects, costs and the reference catalog through tools.',
      'Mutating tools are paused for the operator to confirm; never claim one succeeded until its tool result says so.',
      'Never ask for or reveal API keys. Provider keys are entered by the operator in Settings → Providers.',
      'Cite reference material as [endpoint:<route>] or [decision:<file>], and cite runs as [run:<runId>].',
      'A skipped check is not a pass. A run with no artifacts has no artifacts: say that rather than guessing.',
      active === null
        ? 'This conversation is not bound to a project; ask which project to use.'
        : `This conversation is bound to ${active.name} (${active.id}) at ${active.root}.`,
      `Service state: ${this.deps.services.status().api} API / ${this.deps.services.status().worker} worker.`,
      root === null ? 'No repository is selected.' : `Repository: ${root}.`,
      catalog === '' ? 'No reference catalog is available.' : `Reference catalog:\n${catalog}`,
    ].join('\n');
  }

  private async executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case 'get_service_status':
        return this.deps.services.status();
      case 'list_projects':
        return this.deps.projects.list();
      case 'list_runs': {
        const status = optionalString(args, 'status') as RunStatus | undefined;
        return this.deps.control.listRuns(status === undefined ? { limit: 20 } : { status, limit: 20 });
      }
      case 'get_run':
        return this.deps.control.getRun(stringArg(args, 'runId'));
      case 'get_run_events':
        return this.deps.control.events(stringArg(args, 'runId'));
      case 'get_run_artifacts': {
        const runId = stringArg(args, 'runId');
        const projectId = optionalString(args, 'projectId') ?? this.runProject(runId);
        if (projectId === null) {
          throw new Error('the run has no project; pass projectId');
        }
        return this.summarizeArtifacts(projectId, runId);
      }
      case 'list_approvals':
        return this.deps.control.pendingApprovals();
      case 'list_project_runs': {
        const projectId = optionalString(args, 'projectId') ?? this.activeProjectId();
        if (projectId === null) {
          throw new Error('no project is active');
        }
        return this.deps.projects.runs(projectId);
      }
      case 'search_reference': {
        const query = stringArg(args, 'query').toLowerCase();
        const root = this.deps.settings.get().repoRoot;
        if (root === null) {
          return [];
        }
        return buildReference(root)
          .filter((entry) => `${entry.title} ${entry.body} ${entry.tags.join(' ')}`.toLowerCase().includes(query))
          .slice(0, 12);
      }
      case 'get_costs': {
        const control = this.deps.settings.get().control;
        const runs = await this.deps.control.listRuns({ limit: 10 });
        const recent = await Promise.all(
          runs.map(async (run) => {
            const events = await this.deps.control.events(run.runId).catch(() => []);
            let costUsd = 0;
            let calls = 0;
            for (const event of events) {
              if (event.type !== 'model.usage') {
                continue;
              }
              const payload = (event.payload ?? {}) as Record<string, unknown>;
              calls += 1;
              if (typeof payload.costUsd === 'number') {
                costUsd += payload.costUsd;
              }
            }
            return { runId: run.runId, status: run.status, costUsd, calls };
          }),
        );
        return {
          costCapUsd: control.costCapUsd,
          runBudgetUsd: control.runBudgetUsd,
          recent,
          note: 'cost is summed from recorded model.usage events; a call with no reported cost is absent from the sum',
        };
      }
      case 'create_run':
        return this.createRun(args);
      case 'promote_run': {
        const runId = stringArg(args, 'runId');
        const projectId = optionalString(args, 'projectId') ?? this.runProject(runId);
        if (projectId === null) {
          throw new Error('the run has no project; pass projectId');
        }
        const blocked = this.deps.projects.promotionBlocked(projectId, runId);
        if (blocked !== null) {
          throw new Error(blocked);
        }
        return this.deps.projects.promote(projectId, runId, args.overwrite === true);
      }
      case 'decide_approval': {
        const approvalId = stringArg(args, 'approvalId');
        const outcome = stringArg(args, 'outcome');
        const rationale = optionalString(args, 'rationale') ?? '';
        if (outcome !== 'approved' && outcome !== 'denied') {
          throw new Error("outcome must be 'approved' or 'denied'");
        }
        if (outcome === 'denied' && rationale.trim() === '') {
          throw new Error('a denial needs a rationale');
        }
        return this.deps.control.decide(approvalId, { outcome, rationale });
      }
      case 'set_kill_switch': {
        const scope = stringArg(args, 'scope');
        if (scope !== 'global' && scope !== 'product' && scope !== 'agent') {
          throw new Error('scope must be global, product or agent');
        }
        const scopeRef = scope === 'global' ? null : stringArg(args, 'scopeRef');
        return this.deps.control.setKillSwitch({
          scope,
          scopeRef,
          enabled: args.enabled === true,
          reason: stringArg(args, 'reason'),
        });
      }
      case 'ack_alert': {
        const seq = typeof args.seq === 'number' && Number.isInteger(args.seq) ? args.seq : null;
        if (seq === null || seq < 1) {
          throw new Error('seq must be a positive integer');
        }
        await this.deps.control.ackAlert(seq);
        return { acked: seq };
      }
      case 'set_budget': {
        const current = this.deps.settings.get();
        const costCapUsd =
          args.costCapUsd === null ? null : typeof args.costCapUsd === 'number' && args.costCapUsd >= 0 ? args.costCapUsd : current.control.costCapUsd;
        const runBudgetUsd =
          args.runBudgetUsd === null ? null : typeof args.runBudgetUsd === 'number' && args.runBudgetUsd >= 0 ? args.runBudgetUsd : current.control.runBudgetUsd;
        this.deps.settings.update({
          control: { ...current.control, costCapUsd, runBudgetUsd },
        });
        if (this.deps.services.status().api === 'running') {
          await this.deps.services.restartWorker();
        }
        return { costCapUsd, runBudgetUsd, workerRestarted: this.deps.services.status().api === 'running' };
      }
      case 'start_services':
        return this.deps.services.start();
      case 'stop_services':
        return this.deps.services.stop();
      default:
        throw new Error(`unknown tool '${name}'`);
    }
  }

  /** Artifacts, summarised: a chat row must never carry a whole file body. */
  private summarizeArtifacts(projectId: string, runId: string): unknown {
    const artifacts = loadArtifacts(this.deps.projects, projectId, runId);
    return {
      runId: artifacts.runId,
      projectId: artifacts.projectId,
      artifactsPath: artifacts.artifactsPath,
      workspaceDir: artifacts.workspaceDir,
      plan: artifacts.plan,
      builds: artifacts.builds.map((build) => ({
        attempt: build.attempt,
        summary: build.summary,
        passed: build.passed,
        files: build.files.map((file) => ({
          path: file.path,
          newFile: file.before === null,
          beforeCharacters: file.before?.length ?? 0,
          afterCharacters: file.after.length,
        })),
        checks: build.checks,
        qa: build.qa,
        knownLimitations: build.knownLimitations,
      })),
      verification: artifacts.verification,
      contexts: artifacts.contexts.map((context) => ({
        stage: context.stage,
        included: context.manifest.included.length,
        omitted: context.manifest.omitted.length,
        truncatedFiles: context.manifest.included.filter((entry) => entry.truncated).length,
        usedChars: context.manifest.usedChars,
        budgetChars: context.manifest.budgetChars,
      })),
      files: artifacts.files.slice(0, 200),
      fileCount: artifacts.files.length,
      note: 'File contents are not included; use the run page to read a file.',
    };
  }

  private keyFor(provider: string): string | null {
    const generic = this.deps.secrets.get('modelApiKey');
    if (generic !== null) {
      return generic;
    }
    switch (provider.toLowerCase()) {
      case 'openai':
        return this.deps.secrets.get('openaiApiKey');
      case 'anthropic':
        return this.deps.secrets.get('anthropicApiKey');
      case 'google':
        return this.deps.secrets.get('googleApiKey');
      default:
        return null;
    }
  }

  private activeProjectId(): string | null {
    const control = this.deps.settings.get().control;
    if (control.activeProjectId !== null) {
      return control.activeProjectId;
    }
    return this.deps.projects.active()?.id ?? null;
  }

  private runProject(runId: string): string | null {
    for (const project of this.deps.projects.list()) {
      if (this.deps.projects.runs(project.id).some((run) => run.runId === runId)) {
        return project.id;
      }
    }
    return null;
  }

  private async createRun(args: Record<string, unknown>): Promise<unknown> {
    const mode = stringArg(args, 'mode');
    const projectId = optionalString(args, 'projectId') ?? this.activeProjectId();
    if (projectId === null) {
      throw new Error('no project is active; create a project first');
    }
    const project = this.deps.projects.get(projectId);
    const active = this.deps.settings.get().control.activeProjectId;
    if (active !== project.id) {
      this.deps.projects.setActive(project.id);
      const current = this.deps.settings.get();
      this.deps.settings.update({ control: { ...current.control, activeProjectId: project.id } });
    }

    let body: unknown;
    let spec: string;
    let runMode: ProjectRun['mode'];
    if (mode === 'task') {
      const task = AgentTaskSchema.parse(stringArg(args, 'task'));
      body = { kind: 'build', stages: agentPathStages(task) };
      spec = task;
      runMode = 'task';
    } else if (mode === 'research' || mode === 'product') {
      const sources = Array.isArray(args.sources)
        ? (args.sources as { url?: unknown; category?: unknown }[]).map((source) => ({
            url: source.url,
            category: source.category,
          }))
        : [];
      const request = ResearchRequestSchema.parse({
        goal: stringArg(args, 'goal'),
        market: stringArg(args, 'market'),
        sources,
        ...(Array.isArray(args.geography)
          ? { geography: (args.geography as unknown[]).filter((entry): entry is string => typeof entry === 'string') }
          : {}),
      });
      body =
        mode === 'product'
          ? { kind: 'product', stages: productStages(request) }
          : { kind: 'research', stages: researchStages(request, { draftSpec: true }) };
      spec = `${request.goal} — ${request.market}`;
      runMode = mode;
    } else {
      throw new Error("mode must be 'task', 'research' or 'product'");
    }
    const parsed = CreateRunBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new Error(parsed.error.issues.map((issue) => issue.message).join('; '));
    }

    if (!(await this.deps.control.health())) {
      const started = await this.deps.services.start();
      if (started.api !== 'running') {
        throw new Error(started.detail ?? 'the local API could not start');
      }
    }
    const serviceState = this.deps.services.status();
    if (
      serviceState.api !== 'running' ||
      serviceState.worker !== 'running' ||
      serviceState.projectId !== project.id
    ) {
      let restarted = serviceState;
      if (serviceState.projectId !== project.id || serviceState.worker !== 'running') {
        restarted = await this.deps.services.restartWorker();
      }
      if (restarted.worker !== 'running' || restarted.projectId !== project.id) {
        throw new Error(restarted.detail ?? 'the local worker is not ready for this project');
      }
    }
    const created = await this.deps.control.createRun({
      projectId: project.id,
      body: parsed.data,
      spec,
      mode: runMode,
    });
    return created;
  }

  // ---- storage --------------------------------------------------------------------------------

  private current(): ChatSession {
    const found = this.activeId === null ? undefined : this.store.get(this.activeId);
    if (found !== undefined) {
      return found;
    }
    const first = this.sessions()[0];
    if (first !== undefined) {
      const session = this.store.get(first.id);
      if (session !== undefined) {
        this.activeId = session.id;
        return session;
      }
    }
    const session = this.fresh();
    this.store.set(session.id, session);
    this.activeId = session.id;
    this.persist(session);
    this.persistIndex();
    return session;
  }

  private requireSession(conversationId: string): ChatSession {
    const session = this.store.get(conversationId);
    if (session === undefined) {
      throw new Error(`conversation '${conversationId}' does not exist`);
    }
    return session;
  }

  private sessionForSend(request: ChatSendRequest): ChatSession {
    if (request.conversationId !== undefined) {
      const session = this.requireSession(request.conversationId);
      this.activeId = session.id;
      this.persistIndex();
      return session;
    }
    const session = this.current();
    this.activeId = session.id;
    this.persistIndex();
    return session;
  }

  private fresh(): ChatSession {
    const now = new Date().toISOString();
    return {
      id: `chat-${randomUUID()}`,
      title: 'New conversation',
      projectId: null,
      createdAt: now,
      updatedAt: now,
      messages: [],
      modelMessages: [],
      pending: null,
    };
  }

  private summaryOf(session: ChatSession): ChatSessionSummary {
    return {
      id: session.id,
      title: session.title,
      projectId: session.projectId,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      messageCount: session.messages.length,
      hasPending: session.pending !== null,
    };
  }

  private sessionFile(id: string): string {
    return join(this.deps.dir, `${id}.json`);
  }

  private indexFile(): string {
    return join(this.deps.dir, 'index.json');
  }

  private loadAll(): void {
    mkdirSync(this.deps.dir, { recursive: true });
    let loaded = false;
    let files: string[] = [];
    try {
      files = readdirSync(this.deps.dir).filter((file) => file.endsWith('.json') && file !== 'index.json');
    } catch {
      files = [];
    }
    for (const file of files) {
      const session = this.readSession(join(this.deps.dir, file));
      if (session !== null) {
        this.store.set(session.id, session);
        loaded = true;
      }
    }
    if (!loaded) {
      const migrated = this.migrateLegacy();
      if (migrated !== null) {
        this.store.set(migrated.id, migrated);
        this.persist(migrated);
        this.activeId = migrated.id;
        loaded = true;
      }
    }
    if (!loaded) {
      const session = this.fresh();
      this.store.set(session.id, session);
      this.persist(session);
      this.activeId = session.id;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.indexFile(), 'utf8')) as Partial<Index>;
      if (typeof parsed.activeId === 'string' && this.store.has(parsed.activeId)) {
        this.activeId = parsed.activeId;
      }
    } catch {
      // No index yet: the newest session wins.
    }
    if (this.activeId === null) {
      this.activeId = this.sessions()[0]?.id ?? null;
    }
    this.persistIndex();
  }

  private readSession(file: string): ChatSession | null {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ChatSession>;
      if (typeof parsed.id !== 'string' || !Array.isArray(parsed.messages) || !Array.isArray(parsed.modelMessages)) {
        return null;
      }
      const now = new Date().toISOString();
      const session: ChatSession = {
        id: parsed.id,
        title: typeof parsed.title === 'string' && parsed.title.trim() !== '' ? parsed.title : 'Conversation',
        projectId: typeof parsed.projectId === 'string' ? parsed.projectId : null,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : now,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : now,
        messages: parsed.messages.map((message) => ({
          ...message,
          ...(message.content.trim() === 'Running tools…' ? { content: '' } : {}),
        })),
        modelMessages: parsed.modelMessages,
        pending:
          parsed.pending !== null &&
          parsed.pending !== undefined &&
          typeof parsed.pending.messageId === 'string' &&
          Array.isArray(parsed.pending.calls) &&
          Array.isArray(parsed.pending.raw)
            ? parsed.pending
            : null,
      };
      this.repair(session);
      return session;
    } catch {
      return null;
    }
  }

  /**
   * Repairs an interrupted history. Pairing is per assistant message: a tool message answers the call
   * that precedes it, and a reused id cannot be masked by an earlier answer.
   */
  private repair(session: ChatSession): void {
    const claimed = new Set<ModelMessage>();
    const repaired: ModelMessage[] = [];
    const awaiting = new Set(session.pending?.raw.map((call) => call.id) ?? []);
    for (let index = 0; index < session.modelMessages.length; index += 1) {
      const message = session.modelMessages[index];
      if (message === undefined) {
        continue;
      }
      repaired.push(message);
      if (message.role !== 'assistant') {
        continue;
      }
      for (const call of message.tool_calls ?? []) {
        if (awaiting.has(call.id)) {
          continue;
        }
        const answer = session.modelMessages
          .slice(index + 1)
          .find((entry) => entry.role === 'tool' && entry.tool_call_id === call.id && !claimed.has(entry));
        if (answer !== undefined) {
          claimed.add(answer);
          continue;
        }
        const error = 'Tool execution was interrupted; the operator must check its result before retrying.';
        repaired.push({ role: 'tool', tool_call_id: call.id, content: clipForModel({ error }) });
        for (const visible of session.messages) {
          const tool = visible.toolCalls?.find((entry) => entry.id === call.id);
          if (tool !== undefined) {
            tool.status = 'error';
            tool.error = error;
          }
        }
      }
    }
    session.modelMessages = repaired;
  }

  private migrateLegacy(): ChatSession | null {
    const file = this.deps.legacyFile;
    if (file === undefined || !existsSync(file)) {
      return null;
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<ChatSession>;
      if (typeof parsed.id !== 'string' || !Array.isArray(parsed.messages) || !Array.isArray(parsed.modelMessages)) {
        return null;
      }
      const session = this.readSession(file);
      if (session === null) {
        return null;
      }
      session.title = session.title === 'Conversation' || session.title === 'New conversation' ? 'Conversation 1' : session.title;
      return session;
    } catch {
      return null;
    }
  }

  private persist(session: ChatSession): void {
    mkdirSync(this.deps.dir, { recursive: true });
    const data = JSON.stringify(session, null, 2);
    const file = this.sessionFile(session.id);
    const temporary = `${file}.tmp`;
    try {
      writeFileSync(temporary, `${data}\n`, 'utf8');
      renameSync(temporary, file);
    } catch {
      writeFileSync(file, `${data}\n`, 'utf8');
      rmSync(temporary, { force: true });
    }
    this.persistIndex();
  }

  private persistIndex(): void {
    mkdirSync(this.deps.dir, { recursive: true });
    const index: Index = { activeId: this.activeId, sessions: this.sessions() };
    const file = this.indexFile();
    const temporary = `${file}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
      renameSync(temporary, file);
    } catch {
      writeFileSync(file, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
      rmSync(temporary, { force: true });
    }
  }
}
