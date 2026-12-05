import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import type { z } from 'zod';

import { approvalPatterns, authorizeDecision } from '@buildasaas/approvals';
import {
  CreateRunBodySchema,
  DecisionBodySchema,
  DeployBodySchema,
  RunStatusSchema,
  SetKillSwitchBodySchema,
  deployStages,
} from '@buildasaas/contracts';
import type { ProjectSummary, StageSpecSchema, SystemHealth } from '@buildasaas/contracts';
import { analyzeFailures } from '@buildasaas/memory';
import type { ChainedEvent, RunRecord } from '@buildasaas/memory';
import { describeError, scrubValue } from '@buildasaas/observability';
import type { RunRequest, StageSpec } from '@buildasaas/runtime';

import { loadAppsProxyConfig, registerAppsProxy } from './apps-proxy.js';
import { bearerToken, tokenMatches } from './auth.js';
import type { ApiConfig } from './config.js';
import type { ApiDeps, RunUsageReader, SettingsView } from './ports.js';

/** `deployProvenanceId` is optional because a test (and an unconfigured deployment) has none. */
type AppConfig = Pick<
  ApiConfig,
  'token' | 'operator' | 'operatorRoles' | 'corsOrigin' | 'streamPollMs'
> & { deployProvenanceId?: string | null };

/** How many events one SSE poll delivers; a backlog drains over successive polls. */
const STREAM_BATCH = 200;

function toEvent(event: ChainedEvent): {
  seq: number;
  actor: string;
  type: string;
  payload: unknown;
  at: string;
} {
  return {
    seq: event.seq,
    actor: event.actor,
    type: event.type,
    payload: event.payload,
    at: event.at,
  };
}

/** zod's optionals are `T | undefined`; `StageSpec`'s are absent-or-`T` (exactOptionalPropertyTypes). */
function toStageSpec(stage: z.infer<typeof StageSpecSchema>): StageSpec {
  return {
    key: stage.key,
    action: stage.action,
    resource: stage.resource,
    ...(stage.params === undefined ? {} : { params: stage.params }),
    ...(stage.capability === undefined ? {} : { capability: stage.capability }),
    ...(stage.skillId === undefined ? {} : { skillId: stage.skillId }),
    ...(stage.retrySafe === undefined ? {} : { retrySafe: stage.retrySafe }),
    ...(stage.trustLabel === undefined ? {} : { trustLabel: stage.trustLabel }),
    ...(stage.provenanceId === undefined ? {} : { provenanceId: stage.provenanceId }),
  };
}

async function parseBody<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<{ ok: true; value: z.infer<S> } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, response: c.json({ error: 'body must be JSON' }, 400) };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: c.json({ error: 'invalid body', issues: parsed.error.issues }, 400),
    };
  }
  return { ok: true, value: parsed.data };
}

function positiveInt(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined || raw === '') {
    return fallback;
  }
  return /^\d+$/.test(raw) ? Number(raw) : null;
}

export interface AppOptions {
  /**
   * The directory holding the built console (`index.html` plus its assets). Present, the API serves
   * it same-origin, so one command and one port open the whole app and CORS never applies. Absent —
   * a source checkout with no build — nothing is served and the API is just the API.
   */
  uiDist?: string;
  /**
   * The product proxy's own configuration, read from `PRODUCT_PROXY_*`. Absent, it is read from the
   * process environment; the tests pass it explicitly so a developer's environment cannot change what a
   * test asserts about the proxy.
   */
  appsProxy?: { methods: ReadonlySet<string>; timeoutMs: number };
}

/**
 * Groups runs into projects by `productId`. There is no project record to join on, so this is the only
 * honest derivation: the newest run's status is the group's status, and the group's cost is what its
 * runs recorded — null when none did, because "no usage recorded" is not a spend of zero.
 *
 * Runs carrying no `productId` are grouped together under a null key. They are not dropped: a run with
 * no product is still a run somebody started, and hiding it would make the count wrong.
 */
async function summarizeProjects(
  runs: readonly RunRecord[],
  usage: RunUsageReader | undefined,
): Promise<ProjectSummary[]> {
  const groups = new Map<string | null, RunRecord[]>();
  for (const run of runs) {
    const key = run.productId;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [run]);
    } else {
      group.push(run);
    }
  }
  const costs =
    usage === undefined ? null : await usage.costs(runs.map((run) => run.runId)).catch(() => null);

  const summaries: ProjectSummary[] = [];
  for (const [productId, group] of groups) {
    // `list` answers newest-first, but the group's order is the contract this relies on, so it is
    // re-established here rather than assumed.
    const newestFirst = [...group].sort((a, b) =>
      a.requestedAt < b.requestedAt ? 1 : a.requestedAt > b.requestedAt ? -1 : 0,
    );
    const latest = newestFirst[0];
    if (latest === undefined) {
      continue;
    }
    let costUsd: number | null = null;
    if (costs !== null) {
      for (const run of newestFirst) {
        const cost = costs.get(run.runId);
        if (typeof cost === 'number') {
          costUsd = (costUsd ?? 0) + cost;
        }
      }
    }
    summaries.push({
      productId,
      runs: newestFirst.length,
      activeRuns: newestFirst.filter(
        (run) => run.status === 'pending' || run.status === 'running',
      ).length,
      latestStatus: latest.status,
      latestRunId: latest.runId,
      lastActivityAt: latest.finishedAt ?? latest.startedAt ?? latest.requestedAt,
      costUsd,
    });
  }
  // Most recently active first, so the list reads as a workspace rather than an arbitrary grouping.
  return summaries.sort((a, b) => ((a.lastActivityAt ?? '') < (b.lastActivityAt ?? '') ? 1 : -1));
}

/**
 * The control plane over HTTP. Every route except `/api/health` requires the bearer token; every
 * mutation acts as the configured operator and is appended to the hash-chained log, so the audit
 * trail of "who flipped the kill switch" is the same chain that records what the engine did.
 */
export function createApp(deps: ApiDeps, config: AppConfig, options: AppOptions = {}): Hono {
  const app = new Hono();
  const resolveRoles = (actor: string): string[] =>
    actor === config.operator ? config.operatorRoles : [];

  if (config.corsOrigin !== null) {
    app.use(
      '/api/*',
      cors({ origin: config.corsOrigin, allowHeaders: ['Authorization', 'Content-Type'] }),
    );
  }

  app.get('/api/health', async (c) => {
    const ready = deps.ready === undefined ? true : await deps.ready().catch(() => false);
    return c.json({ ok: ready }, ready ? 200 : 503);
  });

  app.use('/api/*', async (c, next) => {
    // EventSource cannot set headers, so the stream alone also accepts `?token=`. That puts the token
    // in a URL, which is acceptable only because the API is local and single-operator (docs/API.md).
    const presented =
      bearerToken(c.req.header('Authorization')) ??
      (c.req.path === '/api/stream' ? (c.req.query('token') ?? null) : null);
    if (!tokenMatches(presented, config.token)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
    return undefined;
  });

  // A deployed product is reached through the same token as the control plane, and for the same reason:
  // it is model-written code running in the operator's workspace on the operator's behalf. The proxy
  // strips `authorization` before forwarding, so the token reaches the proxy and never the product.
  app.use('/apps/*', async (c, next) => {
    if (!tokenMatches(bearerToken(c.req.header('Authorization')), config.token)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
    return undefined;
  });

  app.onError((error, c) => {
    // Never the stack, and through the scrubbing describer, so a credential in an error stays out.
    console.error(`api: ${c.req.method} ${c.req.path}: ${describeError(error)}`);
    return c.json({ error: 'internal error' }, 500);
  });

  app.get('/api/runs', async (c) => {
    const statusRaw = c.req.query('status');
    const status = statusRaw === undefined ? undefined : RunStatusSchema.safeParse(statusRaw);
    if (status !== undefined && !status.success) {
      return c.json({ error: `unknown status '${statusRaw}'` }, 400);
    }
    const limit = positiveInt(c.req.query('limit'), 50);
    if (limit === null) {
      return c.json({ error: 'limit must be a positive integer' }, 400);
    }
    const before = c.req.query('before');
    if (before !== undefined && Number.isNaN(Date.parse(before))) {
      return c.json({ error: 'before must be an ISO-8601 timestamp' }, 400);
    }
    const runs = await deps.runs.list({
      limit,
      ...(status === undefined ? {} : { status: status.data }),
      ...(before === undefined ? {} : { before }),
    });
    return c.json({ runs });
  });

  app.post('/api/runs', async (c) => {
    const body = await parseBody(c, CreateRunBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const runId = body.value.runId ?? `run-${randomUUID()}`;
    // A repeat id is refused rather than silently ignored: `startRun` is idempotent on the intent row
    // but would still enqueue a second job carrying this (possibly different) request.
    if ((await deps.runs.get(runId)) !== null) {
      return c.json({ error: `run '${runId}' already exists` }, 409);
    }
    const request: RunRequest = {
      runId,
      actor: config.operator,
      kind: body.value.kind,
      stages: body.value.stages.map(toStageSpec),
      ...(body.value.productId === undefined ? {} : { productId: body.value.productId }),
    };
    await deps.startRun(request);
    return c.json({ runId }, 202);
  });

  app.get('/api/runs/:id', async (c) => {
    const run = await deps.runs.get(c.req.param('id'));
    // Absent is 404, never a synthesized `pending`: no record means the system knows nothing.
    return run === null ? c.json({ error: 'run not found' }, 404) : c.json(run);
  });

  app.get('/api/runs/:id/events', async (c) => {
    const runId = c.req.param('id');
    if ((await deps.runs.get(runId)) === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    const events = await deps.events.readByRun(runId);
    return c.json({ events: events.map(toEvent) });
  });

  app.get('/api/runs/:id/approvals', async (c) => {
    const runId = c.req.param('id');
    // A mistyped id must say "no such run", not "this run raised no approvals": the latter is an
    // affirmative statement about a run the system knows nothing about. Same rule as every sibling.
    if ((await deps.runs.get(runId)) === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    const approvals = await deps.approvals.listByRun(runId);
    return c.json({ approvals });
  });

  // What a run has deployed. A mistyped run id is 404 for the same reason as every sibling: the answer
  // "this run deployed nothing" is a claim about a run, and it is not one to make about a run that does
  // not exist. Absent deployment wiring (the containerised stack) is also 404 — not an empty list, which
  // would claim the capability exists and found nothing.
  app.get('/api/runs/:id/deployments', async (c) => {
    const runId = c.req.param('id');
    if ((await deps.runs.get(runId)) === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    if (deps.deployments === undefined) {
      return c.json({ error: 'deployment is not configured for this API' }, 404);
    }
    return c.json({ deployments: await deps.deployments.listByRun(runId) });
  });

  // What a **product** has deployed, newest first. This is the read the console's Deployment card and
  // Projects row use, because a deployment belongs to the product: a deploy starts its own release run, so
  // reading by run would show "not deployed" on the run whose product is live. A project that merely has no
  // deployments is an empty list — the project id is not an existence claim, unlike a run id.
  app.get('/api/projects/:id/deployments', async (c) => {
    if (deps.deployments === undefined) {
      return c.json({ error: 'deployment is not configured for this API' }, 404);
    }
    return c.json({ deployments: await deps.deployments.listByProject(c.req.param('id')) });
  });

  // One deployment, in full: its state, its reason, and the checks verification recorded. A deployment
  // that is `blocked` or `rejected` is not a failure, and the record's own `state` says which it is.
  app.get('/api/deployments/:id', async (c) => {
    if (deps.deployments === undefined) {
      return c.json({ error: 'deployment is not configured for this API' }, 404);
    }
    const record = await deps.deployments.get(c.req.param('id'));
    return record === null ? c.json({ error: 'deployment not found' }, 404) : c.json(record);
  });

  /**
   * The launch path: deploy what a run built.
   *
   * This route does **not** call the deployment provider, and it cannot approve anything. It enqueues one
   * ordinary run whose two stages are `build-image` and `deploy`, and every gate those stages meet is the
   * one that already exists: the executor's policy check per stage, the deployment service's policy and
   * environment capability, the approval read from the approval system's records, and `fromRun` refusing
   * any release the caller did not build. The console gains a request path, not a bypass.
   *
   * Three refusals happen here rather than in a worker, because they are about the *request*:
   *   - an unknown run is 404;
   *   - a run that is not `succeeded` is 400 (nothing was accepted, so there is nothing to ship);
   *   - a run carrying no `productId` is 400 (a deployment record is project-scoped, and inventing a
   *     project id would put the record somewhere nobody asked for).
   *
   * The source run is the run named in the path. `build-image` packages **that** run's reviewed
   * workspace, and `deploy` ships the image it recorded — so this route names what to deploy and nothing
   * about *what it is*.
   */
  app.post('/api/runs/:id/deploy', async (c) => {
    const sourceRunId = c.req.param('id');
    const source = await deps.runs.get(sourceRunId);
    if (source === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    const body = await parseBody(c, DeployBodySchema);
    if (!body.ok) {
      return body.response;
    }
    if (source.status !== 'succeeded') {
      // A deploy of work nobody accepted is not a request worth queueing: `build-image` would refuse it
      // anyway (build-handler.ts), and saying so here answers the operator before a job is created.
      return c.json(
        {
          error: `run '${sourceRunId}' is ${source.status}; only a succeeded run can be deployed`,
          status: source.status,
          reason: source.reason,
        },
        400,
      );
    }
    if (source.productId === null) {
      return c.json(
        {
          error: `run '${sourceRunId}' carries no product id, so it belongs to no project to deploy`,
        },
        400,
      );
    }

    const runId = `deploy-${randomUUID()}`;
    const request: RunRequest = {
      runId,
      actor: config.operator,
      kind: 'release',
      productId: source.productId,
      stages: deployStages({
        projectId: source.productId,
        service: body.value.service,
        environment: body.value.environment,
        sourceRun: sourceRunId,
        ...(config.deployProvenanceId === null || config.deployProvenanceId === undefined
          ? {}
          : { provenanceId: config.deployProvenanceId }),
      }).map(toStageSpec),
    };
    await deps.startRun(request);
    return c.json({ runId, sourceRunId, productId: source.productId }, 202);
  });

  // Learned governance, as analysis only: what humans decided at each gate. It reports; it never
  // changes a gate, grants a permission or decides an approval.
  app.get('/api/governance/patterns', async (c) => {
    const decided = await deps.approvals.listDecided(1000);
    return c.json({ decisionsRead: decided.length, patterns: approvalPatterns(decided) });
  });

  // Regression intelligence, as analysis only: where one project's recorded failures cluster, by file and
  // by check. It reports; it never runs a test, changes a check or blocks a change.
  app.get('/api/knowledge/regressions', async (c) => {
    const projectId = (c.req.query('projectId') ?? '').trim();
    if (projectId === '') {
      return c.json({ error: 'projectId is required: failures are recorded per project' }, 400);
    }
    return c.json({ projectId, ...analyzeFailures(await deps.knowledge.scopedItems(projectId)) });
  });

  // Projects are derived, not stored: there is no `project` table, so a project is the runs that share
  // a `productId`. Nothing is invented — a group's status is its newest run's status, and its cost is
  // the sum of what those runs actually recorded, or null when none of them recorded any.
  app.get('/api/projects', async (c) => {
    const limit = positiveInt(c.req.query('limit'), 500);
    if (limit === null) {
      return c.json({ error: 'limit must be a positive integer' }, 400);
    }
    const runs = await deps.runs.list({ limit });
    return c.json({ projects: await summarizeProjects(runs, deps.runUsage) });
  });

  // What the system learned, as the reader already returns it. The full provenance blob and the
  // embedding stay out of the wire view: a screen shows what a person can act on.
  app.get('/api/knowledge', async (c) => {
    const raw = (c.req.query('projectId') ?? '').trim();
    if (raw !== '' && !/^[A-Za-z0-9._:-]{1,200}$/.test(raw)) {
      return c.json({ error: 'projectId must be letters, digits and . _ : - only' }, 400);
    }
    const projectId = raw === '' ? undefined : raw;
    const items = await deps.knowledge.scopedItems(projectId);
    return c.json({
      projectId: projectId ?? null,
      items: items.map((item) => ({
        id: item.id,
        layer: item.layer,
        status: item.status,
        statement: item.statement,
        topic: item.topic,
        scope: item.scope,
        confidence: item.confidence,
        projectId: item.projectId,
        tags: [...item.tags],
        createdAt: item.createdAt,
        lastVerifiedAt: item.lastVerifiedAt,
        supersededBy: item.supersededBy,
        deprecated: item.deprecated,
        stale: item.stale,
        evidenceCount: item.evidence.length,
        provenanceSource:
          typeof item.provenance?.source === 'string' ? item.provenance.source : null,
        hasFailure: item.failure !== null,
      })),
    });
  });

  // The aggregate the footer pill and the System Health page read. Every field is measured when the
  // request is answered; a field that could not be measured is null, never assumed healthy.
  app.get('/api/system/health', async (c) => {
    const checkedAt = new Date().toISOString();
    const [ready, queue, switches, unacked] = await Promise.all([
      deps.ready === undefined
        ? Promise.resolve({ ok: true, detail: null as string | null })
        : deps.ready().then(
            (ok) => ({ ok, detail: ok ? null : 'the database did not answer' }),
            (error: unknown) => ({ ok: false, detail: describeError(error) }),
          ),
      deps.queue === undefined
        ? Promise.resolve(null)
        : deps.queue
            .counts()
            .then(
              (counts) => counts,
              () => null,
            ),
      deps.killSwitch.list(),
      deps.alerts.list({ unackedOnly: true }),
    ]);
    const global = switches.find((record) => record.scope === 'global' && record.enabled) ?? null;
    const health: SystemHealth = {
      // `ok` is the database plus the absence of a global stop; a null queue is not an unhealthy one.
      ok: ready.ok && global === null,
      checkedAt,
      database: ready,
      queue,
      killSwitches: { engaged: switches.filter((record) => record.enabled).length, global },
      alerts: { unacked: unacked.length },
      console: { built: deps.consoleBuilt === undefined ? false : deps.consoleBuilt() },
      subsystems: deps.subsystems === undefined ? [] : deps.subsystems(),
    };
    return c.json(health);
  });

  // The effective configuration, without a single secret. A base URL is reduced to its host, so a
  // credential embedded in one cannot ride along; the assembler chooses every field.
  app.get('/api/settings', async (c) => {
    if (deps.settings === undefined) {
      return c.json({ error: 'no configuration is exposed by this deployment' }, 404);
    }
    const settings: SettingsView = await deps.settings();
    // Belt and braces: the scrubber runs over the whole view, so a field added later that happens to
    // carry a credential is redacted rather than served.
    return c.json(scrubValue(settings));
  });

  app.get('/api/approvals', async (c) => {
    const state = c.req.query('state') ?? 'pending';
    if (state !== 'pending') {
      return c.json(
        { error: 'only state=pending is supported; use /api/runs/:id/approvals for history' },
        400,
      );
    }
    return c.json({ approvals: await deps.approvals.listPending() });
  });

  app.post('/api/approvals/:id/decision', async (c) => {
    const id = c.req.param('id');
    const body = await parseBody(c, DecisionBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const existing = await deps.approvals.get(id);
    if (existing === null) {
      return c.json({ error: 'approval not found' }, 404);
    }
    if (existing.decidedAt !== null) {
      return c.json({ error: 'approval already decided', approval: existing }, 409);
    }
    let role: string | null;
    try {
      role = authorizeDecision(existing, config.operator, resolveRoles);
    } catch (error) {
      return c.json({ error: describeError(error) }, 403);
    }
    // `edit-plan` is stored as the pre-existing `edited` outcome: the governance counters already read
    // that, and it is the same fact — a human changed the work rather than accepting or killing it. The
    // raw decision goes in the audit payload, so the record still says which of the two it was.
    const stored = body.value.outcome === 'edit-plan' ? 'edited' : body.value.outcome;
    const feedback = body.value.outcome === 'revise' ? body.value.feedback : undefined;
    const planText = body.value.outcome === 'edit-plan' ? body.value.plan : undefined;
    // The decision and its audit record commit together, so neither can stand without the other.
    const decided = await deps.approvals.decide(
      id,
      {
        outcome: stored,
        actor: config.operator,
        role,
        rationale: body.value.rationale,
        ...(feedback === undefined ? {} : { feedback }),
        ...(planText === undefined ? {} : { planText }),
      },
      (record) => ({
        actor: config.operator,
        type: 'approval.decided',
        payload: {
          runId: record.runId,
          approvalId: id,
          outcome: record.outcome,
          // The decision as it was made. `edit-plan` and `edited` are not the same statement: the column
          // keeps the vocabulary the counters use, and this keeps the one the operator chose.
          decision: body.value.outcome,
          role,
        },
      }),
    );
    if (decided === null) {
      // Lost the race to a concurrent decision: the stored one stands.
      return c.json(
        { error: 'approval already decided', approval: await deps.approvals.get(id) },
        409,
      );
    }
    return c.json(decided);
  });

  app.get('/api/kill-switch', async (c) => c.json({ switches: await deps.killSwitch.list() }));

  app.put('/api/kill-switch', async (c) => {
    const body = await parseBody(c, SetKillSwitchBodySchema);
    if (!body.ok) {
      return body.response;
    }
    // Audited in the same transaction as the change: a switch never moves without its record.
    const record = await deps.killSwitch.set(body.value, (changed) => ({
      actor: config.operator,
      type: 'kill_switch.set',
      payload: {
        scope: changed.scope,
        scopeRef: changed.scopeRef,
        enabled: changed.enabled,
        reason: changed.reason,
      },
    }));
    return c.json(record);
  });

  app.get('/api/alerts', async (c) => {
    const unackedOnly = c.req.query('unacked') === 'true';
    return c.json({ alerts: await deps.alerts.list({ unackedOnly }) });
  });

  app.post('/api/alerts/:seq/ack', async (c) => {
    const seq = positiveInt(c.req.param('seq'), 0);
    if (seq === null || seq === 0) {
      return c.json({ error: 'seq must be a positive integer' }, 400);
    }
    // Every operator mutation is appended to the audit chain (docs/API.md), the ack included — in
    // the same transaction as the ack itself.
    const outcome = await deps.alerts.ack(seq, config.operator, (acked) => ({
      actor: config.operator,
      type: 'alert.acked',
      payload: { alertSeq: seq, outcome: acked },
    }));
    if (outcome === 'not-found') {
      return c.json({ error: 'alert not found' }, 404);
    }
    return c.json({ seq, outcome });
  });

  app.get('/api/stream', async (c) => {
    // Resume from the last delivered sequence; a fresh client starts at the tip, not at genesis.
    const resumeRaw = c.req.header('Last-Event-ID') ?? c.req.query('since');
    let cursor = positiveInt(resumeRaw, -1);
    if (cursor === null) {
      return c.json({ error: 'Last-Event-ID / since must be a non-negative integer' }, 400);
    }
    if (cursor === -1) {
      const tip = await deps.events.read(1);
      cursor = tip[0]?.seq ?? 0;
    }
    let position = cursor;
    return streamSSE(c, async (stream) => {
      // The ready frame carries an id too: a client that drops before any event frame would otherwise
      // reconnect without Last-Event-ID, start at the new tip and skip everything in the gap.
      await stream.writeSSE({
        id: String(position),
        event: 'ready',
        data: JSON.stringify({ seq: position }),
      });
      while (!stream.aborted) {
        const batch = await deps.events.readSince(position, STREAM_BATCH);
        for (const event of batch) {
          await stream.writeSSE({
            id: String(event.seq),
            event: 'event',
            data: JSON.stringify(toEvent(event)),
          });
          position = event.seq;
        }
        if (batch.length < STREAM_BATCH) {
          await stream.sleep(config.streamPollMs);
        }
      }
    });
  });

  // The proxy for deployed products, behind the same bearer token as the rest of `/api` — because a
  // product is model-written code running in the operator's own workspace, and the console reaches it on
  // the operator's behalf. Registered before the console's SPA fallback so `/apps/*` is never answered
  // with the console's HTML.
  if (deps.products !== undefined) {
    const proxyConfig = options.appsProxy ?? loadAppsProxyConfig();
    registerAppsProxy(app, {
      products: deps.products,
      methods: [...proxyConfig.methods].join(','),
      timeoutMs: proxyConfig.timeoutMs,
    });
  }

  // Only when a build is present: a source checkout with no dist must still boot.
  const uiDist = (options.uiDist ?? '').trim();
  if (uiDist !== '' && existsSync(join(uiDist, 'index.html'))) {
    const index = serveStatic({ path: join(uiDist, 'index.html') });
    // Real files (the js/css assets) are served as themselves.
    app.use('/*', serveStatic({ root: uiDist }));
    // SPA fallback: a deep link into the console is a client route, not a missing file. `/api/*` is
    // excluded — a mistyped endpoint must stay a JSON 404, not a 200 HTML page.
    app.get('/*', async (c, next) => {
      if (c.req.path === '/api' || c.req.path.startsWith('/api/')) {
        return next();
      }
      return index(c, next);
    });
  }

  app.notFound((c) => c.json({ error: 'not found' }, 404));
  return app;
}
