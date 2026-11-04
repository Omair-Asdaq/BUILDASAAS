import { randomUUID } from 'node:crypto';

import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import type { z } from 'zod';

import { approvalPatterns, authorizeDecision } from '@buildasaas/approvals';
import {
  CancelRunBodySchema,
  ClaimResolutionBodySchema,
  CreateRunBodySchema,
  DecisionBodySchema,
  EscalateStalledClaimBodySchema,
  ReleaseReservationBodySchema,
  ResolveStalledRunBodySchema,
  RunStatusSchema,
  SetKillSwitchBodySchema,
  SettleReservationBodySchema,
} from '@buildasaas/contracts';
import type { StageSpecSchema } from '@buildasaas/contracts';
import { RESERVATION_STATUSES } from '@buildasaas/memory';
import type { ChainedEvent, ReservationStatus } from '@buildasaas/memory';
import { describeError } from '@buildasaas/observability';
import { RunAlreadyExistsError } from '@buildasaas/orchestrator';
import type { RunRequest, StageSpec } from '@buildasaas/runtime';

import { bearerToken, tokenMatches } from './auth.js';
import type { ApiConfig } from './config.js';
import type { ApiDeps } from './ports.js';

type AppConfig = Pick<
  ApiConfig,
  'token' | 'operator' | 'operatorRoles' | 'corsOrigin' | 'streamPollMs'
> & {
  /**
   * Projects the authenticated operator may submit runs for. Optional so existing embedders keep the
   * prior behaviour; a non-empty list is enforced here before any run is written.
   */
  projectIds?: readonly string[];
  /** Default is the existing unrestricted operator surface. */
  accessScope?: 'operator' | 'project';
};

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

/**
 * A body that is optional on the wire. An absent or empty body is `{}`, so a route whose fields are
 * all optional does not make the caller send one; a body that is present still has to match.
 */
async function parseOptionalBody<S extends z.ZodType>(
  c: Context,
  schema: S,
): Promise<{ ok: true; value: z.infer<S> } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    const text = await c.req.text();
    raw = text.trim() === '' ? {} : JSON.parse(text);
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

/**
 * zod's optional is `T | undefined`, and an audit payload should not carry a key it has no value for:
 * `detail` is in the record exactly when the operator wrote one.
 */
function namedEvidence(evidence: {
  reference: string;
  detail?: string | undefined;
}): { reference: string; detail?: string } {
  return evidence.detail === undefined
    ? { reference: evidence.reference }
    : { reference: evidence.reference, detail: evidence.detail };
}

/**
 * The control plane over HTTP. Every route except `/api/health` requires the bearer token; every
 * mutation acts as the configured operator and is appended to the hash-chained log, so the audit
 * trail of "who flipped the kill switch" is the same chain that records what the engine did.
 */
export function createApp(deps: ApiDeps, config: AppConfig): Hono {
  const app = new Hono();
  const projectScope = config.accessScope === 'project';
  const allowedProjects = [...(config.projectIds ?? [])];
  if (config.accessScope !== undefined && config.accessScope !== 'operator' && config.accessScope !== 'project') {
    throw new Error('invalid API access scope');
  }
  if (projectScope && (allowedProjects.length === 0 || allowedProjects.some((id) => id.trim() === '' || id !== id.trim()))) {
    throw new Error('project access scope requires a nonempty project allowlist');
  }
  if (projectScope && (typeof deps.events.readByRunScoped !== 'function' ||
      typeof deps.approvals.listByRunScoped !== 'function')) {
    throw new Error('project access scope requires scoped event and approval readers');
  }
  const visibleRun = async (runId: string) => {
    const run = await deps.runs.get(runId);
    return run !== null && (!projectScope || (run.productId !== null && allowedProjects.includes(run.productId)))
      ? run : null;
  };
  const resolveRoles = (actor: string): string[] =>
    actor === config.operator ? config.operatorRoles : [];

  if (config.corsOrigin !== null) {
    app.use(
      '/api/*',
      cors({ origin: config.corsOrigin, allowHeaders: ['Authorization', 'Content-Type', 'Last-Event-ID'] }),
    );
  }

  app.get('/api/health', async (c) => {
    const ready = deps.ready === undefined ? true : await deps.ready().catch(() => false);
    return c.json({ ok: ready }, ready ? 200 : 503);
  });

  app.use('/api/*', async (c, next) => {
    const presented = bearerToken(c.req.header('Authorization'));
    if (!tokenMatches(presented, config.token)) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
    return undefined;
  });

  // Project scope exposes only run submission, scoped reads and cancellation. Global controls and
  // every newly added route are denied until they have an authoritative project-scoped design.
  app.use('/api/*', async (c, next) => {
    if (projectScope) {
      const path = c.req.path;
      const method = c.req.method;
      const runCollection = path === '/api/runs' && (method === 'GET' || method === 'POST');
      const runRead = method === 'GET' && /^\/api\/runs\/[^/]+(?:\/(?:events|approvals))?$/.test(path);
      const cancel = method === 'POST' && /^\/api\/runs\/[^/]+\/cancel$/.test(path);
      const approvalList = method === 'GET' && path === '/api/approvals';
      const approvalDecision = method === 'POST' && /^\/api\/approvals\/[^/]+\/decision$/.test(path);
      if (!runCollection && !runRead && !cancel && !approvalList && !approvalDecision) {
        return c.json({ error: 'not available in project scope' }, 403);
      }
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
      ...(projectScope ? { projectIds: allowedProjects } : {}),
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
    // This allowlist restricts submission, not access to existing project data (FA-052).
    // The worker separately rechecks its own list before any stage is claimed.
    const ownedProjects = config.projectIds ?? [];
    if (ownedProjects.length > 0) {
      if (body.value.productId === undefined) {
        return c.json({ error: 'productId is required when project ownership is configured' }, 400);
      }
      if (!ownedProjects.includes(body.value.productId)) {
        return c.json({ error: 'project is not owned by this operator' }, 403);
      }
    }
    const runId = body.value.runId ?? `run-${randomUUID()}`;
    const request: RunRequest = {
      runId,
      actor: config.operator,
      kind: body.value.kind,
      stages: body.value.stages.map(toStageSpec),
      ...(body.value.productId === undefined ? {} : { productId: body.value.productId }),
    };
    try {
      await deps.startRun(request);
    } catch (error) {
      if (error instanceof RunAlreadyExistsError) {
        return c.json({ error: error.message }, 409);
      }
      throw error;
    }
    return c.json({ runId }, 202);
  });

  app.get('/api/runs/:id', async (c) => {
    const run = await visibleRun(c.req.param('id'));
    // Absent is 404, never a synthesized `pending`: no record means the system knows nothing.
    return run === null ? c.json({ error: 'run not found' }, 404) : c.json(run);
  });

  app.get('/api/runs/:id/events', async (c) => {
    const runId = c.req.param('id');
    if ((await visibleRun(runId)) === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    const events = projectScope ? await deps.events.readByRunScoped(runId, allowedProjects) : await deps.events.readByRun(runId);
    return c.json({ events: events.map(toEvent) });
  });

  app.get('/api/runs/:id/approvals', async (c) => {
    if (projectScope && (await visibleRun(c.req.param('id'))) === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    const approvals = projectScope ? await deps.approvals.listByRunScoped(c.req.param('id'), allowedProjects)
      : await deps.approvals.listByRun(c.req.param('id'));
    return c.json({ approvals });
  });

  // Learned governance, as analysis only: what humans decided at each gate. It reports; it never
  // changes a gate, grants a permission or decides an approval.
  app.get('/api/governance/patterns', async (c) => {
    const decided = await deps.approvals.listDecided(1000);
    return c.json({ decisionsRead: decided.length, patterns: approvalPatterns(decided) });
  });

  app.get('/api/approvals', async (c) => {
    const state = c.req.query('state') ?? 'pending';
    if (state !== 'pending') {
      return c.json(
        { error: 'only state=pending is supported; use /api/runs/:id/approvals for history' },
        400,
      );
    }
    return c.json({ approvals: await deps.approvals.listPending(undefined, projectScope ? allowedProjects : undefined) });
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
    if (projectScope && (await visibleRun(existing.runId)) === null) {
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
    // The decision and its audit record commit together, so neither can stand without the other.
    const decided = await deps.approvals.decide(
      id,
      {
        outcome: body.value.outcome,
        actor: config.operator,
        role,
        rationale: body.value.rationale,
      },
      (record) => ({
        actor: config.operator,
        type: 'approval.decided',
        payload: { runId: record.runId, approvalId: id, outcome: record.outcome, role },
      }),
      projectScope ? allowedProjects : undefined,
    );
    if (decided === null) {
      // Lost the race to a concurrent decision: the stored one stands.
      const current = await deps.approvals.get(id);
      if (projectScope && (current === null || (await visibleRun(current.runId)) === null)) {
        return c.json({ error: 'approval not found' }, 404);
      }
      return c.json({ error: 'approval already decided', approval: current }, 409);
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

  // The operator's worklist for work whose outcome is unknown: runs that never reached a terminal
  // state, and claims that were taken and never recorded complete. Reading it changes nothing.
  app.get('/api/recovery/stalled', async (c) => {
    const limit = positiveInt(c.req.query('limit'), 200);
    if (limit === null || limit === 0) {
      return c.json({ error: 'limit must be a positive integer' }, 400);
    }
    // Zero is meaningful here: it lists every unfinished run, however recent.
    const olderThanMs = positiveInt(c.req.query('olderThanMs'), 0);
    if (olderThanMs === null) {
      return c.json({ error: 'olderThanMs must be a non-negative integer' }, 400);
    }
    const offsetRaw = c.req.query('offset');
    const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return c.json({ error: 'offset must be a non-negative integer' }, 400);
    }
    const runId = c.req.query('runId');
    const effects = await deps.recovery.listStalledEffects(
      limit,
      runId === '' ? undefined : runId,
      offset,
    );
    return c.json({
      runs: await deps.runs.listUnfinished(olderThanMs),
      effects,
      // A full page may be the last; the next request is still safe (an empty page) and keeps the
      // operator's position explicit.
      nextOffset: effects.length === limit ? offset + limit : null,
    });
  });

  // A hand-set verdict. The body must attest that the work has stopped and name its evidence; the
  // store refuses anything else, writes the verdict and its audit event in one transaction, and
  // leaves every claim exactly where it was — nothing is re-applied and no owner is reassigned.
  app.post('/api/runs/:id/resolution', async (c) => {
    const runId = c.req.param('id');
    const body = await parseBody(c, ResolveStalledRunBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const result = await deps.recovery.resolveStalled(runId, body.value, (resolution) => ({
      actor: config.operator,
      type: 'run.recovery_resolved',
      payload: resolution,
    }));
    if (result.outcome === 'missing') {
      return c.json({ error: 'run not found' }, 404);
    }
    if (result.outcome === 'already-terminal') {
      return c.json({ error: 'run already terminal', status: result.status }, 409);
    }
    return c.json(result);
  });

  // Escalating one stalled claim records it for follow-up; the claim is not completed, released or
  // re-owned, because reporting an unknown outcome must not re-arm the effect.
  app.post('/api/runs/:id/claim-escalation', async (c) => {
    const runId = c.req.param('id');
    const body = await parseBody(c, EscalateStalledClaimBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const result = await deps.recovery.escalateStalledClaim(
      { runId, stageKey: body.value.stageKey, effectKey: body.value.effectKey },
      { reason: body.value.reason, evidence: body.value.evidence },
      (escalation) => ({
        actor: config.operator,
        type: 'effect.claim_escalated',
        payload: escalation,
      }),
    );
    if (result.outcome === 'missing') {
      return c.json({ error: 'effect claim not found' }, 404);
    }
    if (result.outcome === 'applied') {
      return c.json({ error: 'effect claim is already applied' }, 409);
    }
    return c.json({ runId, ...result });
  });

  // Resolving one stalled claim is the operator's explicit, audited **override** of the claim's
  // at-most-once rule. `applied` records the effect as done. `not-applied` re-arms it: the stalled
  // claim is deleted, so a later attempt can take it again under a new owner token. Nothing here is
  // automatic — reconciliation never calls it — and the ledger refuses to remove an applied row.
  app.post('/api/runs/:id/claim-resolution', async (c) => {
    const runId = c.req.param('id');
    const body = await parseBody(c, ClaimResolutionBodySchema);
    if (!body.ok) {
      return body.response;
    }
    // zod's optional is `string | undefined`; the store's is absent-or-`string`.
    const evidence =
      body.value.evidence.detail === undefined
        ? { reference: body.value.evidence.reference }
        : { reference: body.value.evidence.reference, detail: body.value.evidence.detail };
    const result = await deps.recovery.resolveStalledClaim(
      { runId, stageKey: body.value.stageKey, effectKey: body.value.effectKey },
      { outcome: body.value.outcome, evidence },
      config.operator,
      (resolution) => [
        { actor: config.operator, type: 'effect.claim_resolved', payload: resolution },
        // A second event only when a row was actually removed: `rearmed` is the one outcome that
        // makes the effect attemptable again, and the chain has to say so in its own right.
        ...(resolution.result === 'rearmed'
          ? [
              {
                actor: config.operator,
                type: 'effect.claim_rearmed',
                payload: {
                  runId: resolution.runId,
                  stageKey: resolution.stageKey,
                  effectKey: resolution.effectKey,
                  evidence: resolution.evidence,
                },
              },
            ]
          : []),
      ],
    );
    if (result === null) {
      return c.json({ error: 'effect claim not found' }, 404);
    }
    if (result.outcome === 'not-applied' && result.result === 'already-applied') {
      // The operator attested that the effect did not happen and the ledger says it did. The applied
      // record stands, nothing is deleted, and the attestation is not accepted as a resolution.
      return c.json(
        { error: 'effect claim is already applied; nothing was re-armed', resolution: result },
        409,
      );
    }
    return c.json(result);
  });

  // A cancellation is a durable request about intent, not an outcome: it interrupts no stage that is
  // already running, releases no claim, and re-applies nothing. `202` records a new intent, `200`
  // returns the one already recorded (idempotent), `404` a run this system has no record of, and `409`
  // a run whose verdict is already written.
  app.post('/api/runs/:id/cancel', async (c) => {
    const runId = c.req.param('id');
    if (projectScope && (await visibleRun(runId)) === null) {
      return c.json({ error: 'run not found' }, 404);
    }
    const body = await parseOptionalBody(c, CancelRunBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const result = await deps.cancel.requestCancel(
      runId,
      { actor: config.operator, ...(body.value.reason === undefined ? {} : { reason: body.value.reason }) },
      (intent) => ({ actor: config.operator, type: 'run.cancel_requested', payload: intent }),
      projectScope ? allowedProjects : undefined,
    );
    if (result.outcome === 'missing') {
      return c.json({ error: 'run not found' }, 404);
    }
    if (result.outcome === 'already-terminal') {
      return c.json({ error: 'run already terminal', status: result.status }, 409);
    }
    return c.json(
      { runId, status: 'cancel_requested', cancelRequestedAt: result.intent.requestedAt },
      result.outcome === 'requested' ? 202 : 200,
    );
  });

  // The durable reservation holds a provider attempt leaves behind (readiness gap 7 residual, FA-024).
  // A hold is opened before the call and settled or released once the outcome is known; an attempt
  // whose outcome is **unknown** keeps it open on purpose, and its route's headroom stays reserved
  // until a human says what happened. These three routes are that human. Reading changes nothing;
  // settling and releasing close one **open** row, name the operator in the audit chain, and touch no
  // other row. This is recovery of a reservation: not an invoice, not reconciliation against a
  // provider statement, and never an automatic sweep.
  app.get('/api/model/reservations', async (c) => {
    const reservations = deps.reservations;
    if (reservations === undefined) {
      return c.json({ error: 'reservation store is not configured' }, 503);
    }
    const statusRaw = c.req.query('status');
    if (statusRaw !== undefined && !(RESERVATION_STATUSES as readonly string[]).includes(statusRaw)) {
      return c.json({ error: `unknown status '${statusRaw}'` }, 400);
    }
    // Bounded here as well as in the store, so a bad page is a 400 rather than an error from below.
    const limit = positiveInt(c.req.query('limit'), 200);
    if (limit === null || limit < 1 || limit > 1_000) {
      return c.json({ error: 'limit must be an integer between 1 and 1000' }, 400);
    }
    const offsetRaw = c.req.query('offset');
    const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return c.json({ error: 'offset must be a non-negative integer' }, 400);
    }
    const holds = await reservations.list({
      ...(statusRaw === undefined ? {} : { status: statusRaw as ReservationStatus }),
      limit,
      offset,
    });
    return c.json({ holds });
  });

  // Settling states what the attempt used. The numbers are the operator's attestation — the system has
  // no provider statement to check them against — and only the hold's own row moves: the store's UPDATE
  // is guarded by `status = 'open'`, so a terminal row is refused rather than rewritten.
  app.post('/api/model/reservations/:id/settle', async (c) => {
    const reservations = deps.reservations;
    if (reservations === undefined) {
      return c.json({ error: 'reservation store is not configured' }, 503);
    }
    const id = c.req.param('id');
    const body = await parseBody(c, SettleReservationBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const existing = await reservations.get(id);
    if (existing === null) {
      return c.json({ error: 'reservation hold not found' }, 404);
    }
    if (existing.status !== 'open') {
      return c.json({ error: 'reservation hold is not open', status: existing.status }, 409);
    }
    const settled = await reservations.settleWithAudit(id, {
      actualTokens: body.value.actualTokens,
      actualUsd: body.value.actualUsd,
    }, (hold) => ({
      actor: config.operator,
      type: 'model.reservation_settled',
      payload: { id, route: hold.route, actualTokens: hold.actualTokens, actualUsd: hold.actualUsd,
        evidence: namedEvidence(body.value.evidence) },
    }));
    if (settled === null) {
      // A concurrent settle or release got there first: the stored row stands and nothing is rewritten.
      const current = await reservations.get(id);
      if (current === null) {
        return c.json({ error: 'reservation hold not found' }, 404);
      }
      return c.json({ error: 'reservation hold is not open', status: current.status }, 409);
    }
    return c.json(settled);
  });

  // Releasing states that the attempt never reached the provider, so nothing is recorded as spent. A
  // hold that already left `open` is refused rather than handed back: an unknown outcome must not turn
  // into free headroom on a guess.
  app.post('/api/model/reservations/:id/release', async (c) => {
    const reservations = deps.reservations;
    if (reservations === undefined) {
      return c.json({ error: 'reservation store is not configured' }, 503);
    }
    const id = c.req.param('id');
    const body = await parseBody(c, ReleaseReservationBodySchema);
    if (!body.ok) {
      return body.response;
    }
    const existing = await reservations.get(id);
    if (existing === null) {
      return c.json({ error: 'reservation hold not found' }, 404);
    }
    if (existing.status !== 'open') {
      return c.json({ error: 'reservation hold is not open', status: existing.status }, 409);
    }
    const released = await reservations.releaseWithAudit(id, (hold) => ({
      actor: config.operator,
      type: 'model.reservation_released',
      payload: { id, route: hold.route, evidence: namedEvidence(body.value.evidence) },
    }));
    if (released === null) {
      const current = await reservations.get(id);
      if (current === null) {
        return c.json({ error: 'reservation hold not found' }, 404);
      }
      return c.json({ error: 'reservation hold is not open', status: current.status }, 409);
    }
    return c.json(released);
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

  app.notFound((c) => c.json({ error: 'not found' }, 404));
  return app;
}
