import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { ApprovalRecord } from '@buildasaas/approvals';
import type { Deployment } from '@buildasaas/contracts';
import type { KnowledgeItem, RunRecord } from '@buildasaas/memory';
import {
  ApprovalSchema,
  DeploymentListSchema,
  DeploymentSchema,
  KnowledgeListSchema,
  ProjectListSchema,
  RunListSchema,
  RunSchema,
  SettingsSchema,
  SystemHealthSchema,
} from '@buildasaas/contracts';

import { createApp } from './app.js';
import { InMemoryControlPlane } from './fakes.js';

const TOKEN = 'a-test-token-that-is-long-enough';
const auth = { Authorization: `Bearer ${TOKEN}` };
const json = { ...auth, 'Content-Type': 'application/json' };
const stage = { key: 'build', action: 'sandbox_exec', resource: 'repo' };

function approval(overrides: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    id: 'ap-1',
    runId: 'run-1',
    stageId: 'approve:deploy',
    gateKey: 'deploy',
    operations: ['deploy release r1 to staging'],
    requiredRoles: [],
    raisedAt: Date.now() - 500,
    decidedAt: null,
    outcome: null,
    actor: null,
    role: null,
    rationale: null,
    latencyMs: null,
    ...overrides,
  };
}

let plane: InMemoryControlPlane;
let app: ReturnType<typeof createApp>;

function build(roles: string[] = []): void {
  app = createApp(plane.deps(), {
    token: TOKEN,
    operator: 'operator',
    operatorRoles: roles,
    corsOrigin: null,
    streamPollMs: 100,
  });
}

beforeEach(() => {
  plane = new InMemoryControlPlane();
  build();
});

describe('authentication', () => {
  it('refuses every route without the token, except health', async () => {
    expect((await app.request('/api/health')).status).toBe(200);
    for (const path of ['/api/runs', '/api/approvals', '/api/kill-switch', '/api/alerts', '/api/stream']) {
      expect((await app.request(path)).status, path).toBe(401);
      expect((await app.request(path, { headers: { Authorization: 'Bearer wrong' } })).status, path).toBe(401);
    }
  });

  it('accepts a query token only on the stream', async () => {
    expect((await app.request(`/api/runs?token=${TOKEN}`)).status).toBe(401);
  });

  it('reports not-ready as 503 rather than ok', async () => {
    app = createApp(
      { ...plane.deps(), ready: () => Promise.reject(new Error('db down')) },
      { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 },
    );
    expect((await app.request('/api/health')).status).toBe(503);
  });
});

describe('runs', () => {
  it('starts a run as the operator, never as a caller-named actor', async () => {
    const created = await app.request('/api/runs', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ kind: 'build', stages: [stage] }),
    });
    expect(created.status).toBe(202);
    const { runId } = (await created.json()) as { runId: string };
    expect(plane.started[0]?.actor).toBe('operator');

    const spoofed = await app.request('/api/runs', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ kind: 'build', stages: [stage], actor: 'admin' }),
    });
    expect(spoofed.status).toBe(400);

    const listed = RunListSchema.parse(await (await app.request('/api/runs', { headers: auth })).json());
    expect(listed.runs.map((run) => run.runId)).toEqual([runId]);
    const one = RunSchema.parse(await (await app.request(`/api/runs/${runId}`, { headers: auth })).json());
    expect(one.status).toBe('pending');
  });

  it('refuses a repeated run id instead of enqueueing it twice', async () => {
    const body = JSON.stringify({ runId: 'run-x', kind: 'build', stages: [stage] });
    expect((await app.request('/api/runs', { method: 'POST', headers: json, body })).status).toBe(202);
    expect((await app.request('/api/runs', { method: 'POST', headers: json, body })).status).toBe(409);
    expect(plane.started).toHaveLength(1);
  });

  it('answers 404 for an unknown run, never a synthesized pending', async () => {
    expect((await app.request('/api/runs/nope', { headers: auth })).status).toBe(404);
    expect((await app.request('/api/runs/nope/events', { headers: auth })).status).toBe(404);
    // An empty approvals list would be an affirmative claim about a run that does not exist.
    expect((await app.request('/api/runs/nope/approvals', { headers: auth })).status).toBe(404);
  });

  it('refuses malformed bodies and filters', async () => {
    expect((await app.request('/api/runs', { method: 'POST', headers: json, body: '{' })).status).toBe(400);
    expect((await app.request('/api/runs?status=done', { headers: auth })).status).toBe(400);
    expect((await app.request('/api/runs?limit=-1', { headers: auth })).status).toBe(400);
  });

  it("returns only the run's own events", async () => {
    await plane.startRun({ runId: 'run-1', actor: 'operator', kind: 'build', stages: [] });
    await plane.append({ actor: 'system', type: 'stage.succeeded', payload: { runId: 'run-1' } });
    await plane.append({ actor: 'system', type: 'stage.succeeded', payload: { runId: 'run-2' } });
    const body = (await (await app.request('/api/runs/run-1/events', { headers: auth })).json()) as {
      events: { seq: number }[];
    };
    expect(body.events.map((event) => event.seq)).toEqual([1]);
  });
});

describe('approvals', () => {
  const decide = (id: string, body: unknown): Promise<Response> =>
    Promise.resolve(
      app.request(`/api/approvals/${id}/decision`, { method: 'POST', headers: json, body: JSON.stringify(body) }),
    );

  it('decides once, records it in the audit chain, and answers 409 to a second decision', async () => {
    plane.approvalRecords.set('ap-1', approval());
    const pending = (await (await app.request('/api/approvals', { headers: auth })).json()) as { approvals: unknown[] };
    expect(pending.approvals).toHaveLength(1);

    const first = await decide('ap-1', { outcome: 'approved' });
    expect(first.status).toBe(200);
    const decided = ApprovalSchema.parse(await first.json());
    expect(decided).toMatchObject({ outcome: 'approved', actor: 'operator' });
    expect(plane.eventRows.at(-1)).toMatchObject({ type: 'approval.decided', actor: 'operator' });

    expect((await decide('ap-1', { outcome: 'denied', rationale: 'changed my mind' })).status).toBe(409);
    expect(plane.getApproval('ap-1')?.outcome).toBe('approved');
  });

  it('requires a rationale to deny', async () => {
    plane.approvalRecords.set('ap-1', approval());
    expect((await decide('ap-1', { outcome: 'denied' })).status).toBe(400);
    expect(plane.getApproval('ap-1')?.decidedAt).toBeNull();
  });

  it('refuses a revise with no feedback, and an edit-plan with an empty plan', async () => {
    plane.approvalRecords.set('ap-1', approval());
    // A revise with no instruction is a denial wearing a different label, so it is not accepted at all.
    expect((await decide('ap-1', { outcome: 'revise', rationale: 'wrong shape' })).status).toBe(400);
    expect(
      (await decide('ap-1', { outcome: 'revise', rationale: 'wrong shape', feedback: '   ' })).status,
    ).toBe(400);
    // An empty plan is not an edit.
    expect(
      (await decide('ap-1', { outcome: 'edit-plan', rationale: 'I will write it', plan: '  ' })).status,
    ).toBe(400);
    expect(plane.getApproval('ap-1')?.decidedAt).toBeNull();
  });

  it('stores a revise as `revise` and keeps the feedback on the record', async () => {
    plane.approvalRecords.set('ap-1', approval());
    const response = await decide('ap-1', {
      outcome: 'revise',
      rationale: 'the steps are in the wrong order',
      feedback: 'put the migration before the deploy step',
    });

    expect(response.status).toBe(200);
    const decided = ApprovalSchema.parse(await response.json());
    expect(decided.outcome).toBe('revise');
    // The feedback is what the planner re-plans from, so it must survive the round trip.
    expect(plane.getApproval('ap-1')?.feedback).toBe('put the migration before the deploy step');
    expect(plane.eventRows.at(-1)).toMatchObject({ type: 'approval.decided' });
    expect((plane.eventRows.at(-1)?.payload as { decision?: string }).decision).toBe('revise');
  });

  it('stores an edit-plan as the existing `edited` outcome, with the raw decision on the audit', async () => {
    plane.approvalRecords.set('ap-1', approval());
    const plan = '1. read the invoice\n2. render it as a PDF';
    const response = await decide('ap-1', {
      outcome: 'edit-plan',
      rationale: 'I wrote the plan myself',
      plan,
    });

    expect(response.status).toBe(200);
    // `edited` is the stored outcome, so the governance counters keep reading it unchanged.
    expect(ApprovalSchema.parse(await response.json()).outcome).toBe('edited');
    expect(plane.getApproval('ap-1')?.planText).toBe(plan);
    // The audit keeps the decision the operator actually made, which `edited` alone does not say.
    const audit = plane.eventRows.at(-1);
    expect(audit).toMatchObject({ type: 'approval.decided' });
    expect(audit?.payload as { outcome?: string; decision?: string }).toMatchObject({
      outcome: 'edited',
      decision: 'edit-plan',
    });
  });

  it('refuses a role-restricted approval the operator holds no role for, and allows it with the role', async () => {
    plane.approvalRecords.set('ap-1', approval({ requiredRoles: ['deployer'] }));
    expect((await decide('ap-1', { outcome: 'approved' })).status).toBe(403);
    expect(plane.getApproval('ap-1')?.decidedAt).toBeNull();

    build(['deployer']);
    const allowed = await decide('ap-1', { outcome: 'approved' });
    expect(allowed.status).toBe(200);
    expect(ApprovalSchema.parse(await allowed.json()).role).toBe('deployer');
  });

  it('answers 404 for an unknown approval', async () => {
    expect((await decide('missing', { outcome: 'approved' })).status).toBe(404);
  });

  it('reports each gate’s decision history as analysis, and only to a signed-in operator', async () => {
    for (let index = 0; index < 10; index += 1) {
      plane.approvalRecords.set(
        `ap-${String(index)}`,
        approval({ id: `ap-${String(index)}`, gateKey: 'deploy.staging', decidedAt: 1, outcome: 'approved', latencyMs: 100 }),
      );
    }
    plane.approvalRecords.set('ap-pending', approval({ id: 'ap-pending', gateKey: 'deploy.prod' }));

    expect((await app.request('/api/governance/patterns')).status).toBe(401);
    const response = await app.request('/api/governance/patterns', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { decisionsRead: number; patterns: { gateKey: string; pattern: string }[] };
    expect(body.decisionsRead).toBe(10);
    expect(body.patterns).toEqual([
      expect.objectContaining({ gateKey: 'deploy.staging', pattern: 'always-approved', approved: 10 }),
    ]);
  });
});

describe('kill switch', () => {
  it('sets a switch, audits it, and validates the scope reference', async () => {
    const put = (body: unknown): Promise<Response> =>
      Promise.resolve(app.request('/api/kill-switch', { method: 'PUT', headers: json, body: JSON.stringify(body) }));
    expect((await put({ scope: 'product', enabled: true, reason: 'stop' })).status).toBe(400);
    const set = await put({ scope: 'global', enabled: true, reason: 'incident' });
    expect(set.status).toBe(200);
    expect(plane.eventRows.at(-1)).toMatchObject({ type: 'kill_switch.set', payload: { enabled: true } });
    const listed = (await (await app.request('/api/kill-switch', { headers: auth })).json()) as {
      switches: { enabled: boolean }[];
    };
    expect(listed.switches).toHaveLength(1);
  });
});

describe('alerts', () => {
  it('acknowledges an alert once and refuses a non-alert sequence', async () => {
    const alert = await plane.append({ actor: 'system', type: 'alert.raised', payload: { rule: 'r' } });
    const other = await plane.append({ actor: 'system', type: 'stage.succeeded', payload: {} });
    const ack = (seq: number): Promise<Response> =>
      Promise.resolve(app.request(`/api/alerts/${seq}/ack`, { method: 'POST', headers: auth }));

    expect(await (await ack(alert.seq)).json()).toEqual({ seq: alert.seq, outcome: 'acked' });
    expect(await (await ack(alert.seq)).json()).toEqual({ seq: alert.seq, outcome: 'already-acked' });
    expect((await ack(other.seq)).status).toBe(404);
    expect((await ack(0)).status).toBe(400);

    const unacked = (await (await app.request('/api/alerts?unacked=true', { headers: auth })).json()) as {
      alerts: unknown[];
    };
    expect(unacked.alerts).toHaveLength(0);
  });
});

describe('stream', () => {
  it('delivers events after the resume point, each with its sequence as the SSE id', async () => {
    await plane.append({ actor: 'system', type: 'a', payload: {} });
    await plane.append({ actor: 'system', type: 'b', payload: {} });
    const controller = new AbortController();
    const response = await app.request(`/api/stream?token=${TOKEN}&since=1`, { signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('id: 2')) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      const bytes: unknown = chunk.value;
      text += decoder.decode(bytes as Uint8Array);
    }
    controller.abort();
    await reader.cancel().catch(() => {});
    expect(text).toContain('event: ready');
    // The ready frame carries the resume point as its id, so a drop before any event resumes there.
    expect(text).toMatch(/event: ready\ndata: \{"seq":1\}\nid: 1\n/);
    expect(text).toContain('id: 2');
    // Event 1 itself is not replayed as an event frame.
    expect(text).not.toMatch(/event: event\n[^\n]*\nid: 1\n/);
  });

  it('refuses a malformed resume point', async () => {
    expect((await app.request(`/api/stream?token=${TOKEN}&since=abc`)).status).toBe(400);
  });
});

describe('regression intelligence', () => {
  function failure(id: string, projectId: string, files: string[], tests: string[]): KnowledgeItem {
    return {
      id,
      layer: 'project',
      status: 'project_knowledge',
      statement: `revision rejected for 'run-1': ${id}`,
      topic: 'agent-path/revision',
      scope: 'project',
      confidence: 0.4,
      projectId,
      provenance: { source: 'agent-path:family-a', date: '2026-10-20T00:00:00.000Z', projectId, files, tests, verificationStatus: 'unverified' },
      tags: [],
      retrievalScore: 0,
      createdAt: '2026-10-20T00:00:00.000Z',
      lastVerifiedAt: null,
      supersededBy: null,
      deprecated: false,
      stale: false,
      contentHash: id,
      evidence: [],
      failure: { problem: 'p', attempt: 'a', result: 'r', rootCause: 'c', conditions: 'k', alternativeThatWorked: null, evidence: [] },
      decision: null,
    };
  }

  it('reports where one project’s failures cluster, and only that project’s', async () => {
    plane.knowledgeItems.push(
      failure('f1', 'p1', ['src/cart.ts'], ['cart.test']),
      failure('f2', 'p1', ['src/cart.ts'], ['cart.test']),
      failure('f3', 'p2', ['src/cart.ts'], ['cart.test']),
    );
    expect((await app.request('/api/knowledge/regressions?projectId=p1')).status).toBe(401);
    const response = await app.request('/api/knowledge/regressions?projectId=p1', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { projectId: string; failuresRead: number; recommendations: { path: string; tests: string[] }[] };
    expect(body.projectId).toBe('p1');
    expect(body.failuresRead).toBe(2);
    expect(body.recommendations).toEqual([expect.objectContaining({ path: 'src/cart.ts', tests: ['cart.test'] })]);
  });

  it('refuses a request that names no project: failures are recorded per project', async () => {
    const response = await app.request('/api/knowledge/regressions', { headers: auth });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/projectId is required/);
  });
});

describe('the console, served by the api', () => {
  const config = { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 };

  function builtConsole(): string {
    const directory = mkdtempSync(join(tmpdir(), 'ui-dist-'));
    writeFileSync(join(directory, 'index.html'), '<!doctype html><title>console</title>', 'utf8');
    return directory;
  }

  it('serves the built index at / and falls back to it for a deep client route', async () => {
    const withUi = createApp(plane.deps(), config, { uiDist: builtConsole() });
    expect(await (await withUi.request('/')).text()).toContain('<title>console</title>');
    // A deep link is a client route: the SPA shell, not a 404.
    expect(await (await withUi.request('/projects')).text()).toContain('<title>console</title>');
  });

  it('still answers /api with JSON and 404s an unknown api route', async () => {
    const withUi = createApp(plane.deps(), config, { uiDist: builtConsole() });
    expect((await withUi.request('/api/runs', { headers: auth })).status).toBe(200);
    // The console fallback must not answer for the API namespace: a mistyped endpoint is not a page.
    expect((await withUi.request('/api/nope', { headers: auth })).status).toBe(404);
  });

  it('serves no console when the directory has no index.html, and keeps the API working', async () => {
    // The boot rule: a source checkout with no build still starts, it just has no console.
    const bare = createApp(plane.deps(), config, { uiDist: mkdtempSync(join(tmpdir(), 'ui-empty-')) });
    expect((await bare.request('/')).status).toBe(404);
    expect((await bare.request('/api/health')).status).toBe(200);
  });

  it('serves no console at all when none was configured', async () => {
    expect((await app.request('/')).status).toBe(404);
  });
});

describe('projects, derived from runs', () => {
  const config = { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 };
  const appWith = (): ReturnType<typeof createApp> => createApp(plane.deps(), config);

  function record(id: string, productId: string | null, status: RunRecord['status'], at: string): void {
    plane.runRecords.set(id, {
      runId: id,
      kind: 'build',
      actor: 'operator',
      productId,
      status,
      attempt: null,
      reason: null,
      requestedAt: at,
      startedAt: null,
      finishedAt: null,
    });
  }

  it('groups runs by productId and reports the newest run as the group’s status', async () => {
    record('r1', 'studioflow', 'failed', '2026-11-01T00:00:00.000Z');
    record('r2', 'studioflow', 'running', '2026-11-02T00:00:00.000Z');
    record('r3', 'ecotrack', 'succeeded', '2026-11-03T00:00:00.000Z');

    expect((await appWith().request('/api/projects')).status).toBe(401);
    const response = await appWith().request('/api/projects', { headers: auth });
    expect(response.status).toBe(200);
    const body = ProjectListSchema.parse(await response.json());
    expect(body.projects).toHaveLength(2);
    // Most recently active first.
    expect(body.projects[0]).toMatchObject({
      productId: 'ecotrack',
      runs: 1,
      latestStatus: 'succeeded',
      latestRunId: 'r3',
    });
    expect(body.projects[1]).toMatchObject({
      productId: 'studioflow',
      runs: 2,
      activeRuns: 1,
      latestStatus: 'running',
      latestRunId: 'r2',
    });
  });

  it('keeps runs that carry no product as their own row rather than dropping them', async () => {
    record('r1', null, 'pending', '2026-11-01T00:00:00.000Z');
    record('r2', null, 'succeeded', '2026-11-02T00:00:00.000Z');
    const body = ProjectListSchema.parse(
      await (await appWith().request('/api/projects', { headers: auth })).json(),
    );
    expect(body.projects).toEqual([
      expect.objectContaining({ productId: null, runs: 2, latestRunId: 'r2' }),
    ]);
  });

  it('sums what the runs recorded, and reports cost as unknown when nothing was recorded', async () => {
    record('r1', 'p', 'succeeded', '2026-11-01T00:00:00.000Z');
    record('r2', 'p', 'succeeded', '2026-11-02T00:00:00.000Z');
    record('r3', 'quiet', 'succeeded', '2026-11-03T00:00:00.000Z');
    await plane.append({
      actor: 'agent-path:r1',
      type: 'model.usage',
      payload: { runId: 'r1', stage: 'code', costUsd: 0.25 },
    });
    await plane.append({
      actor: 'agent-path:r2',
      type: 'model.usage',
      payload: { runId: 'r2', stage: 'review', costUsd: 0.125 },
    });

    const body = ProjectListSchema.parse(
      await (await appWith().request('/api/projects', { headers: auth })).json(),
    );
    const byProduct = new Map(body.projects.map((project) => [project.productId, project]));
    expect(byProduct.get('p')?.costUsd).toBeCloseTo(0.375, 10);
    // No usage event at all is not a spend of zero.
    expect(byProduct.get('quiet')?.costUsd).toBeNull();
  });

  it('refuses a malformed limit', async () => {
    expect((await appWith().request('/api/projects?limit=-1', { headers: auth })).status).toBe(400);
    expect((await appWith().request('/api/projects?limit=abc', { headers: auth })).status).toBe(400);
  });
});

describe('knowledge', () => {
  const config = { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 };
  const appWith = (): ReturnType<typeof createApp> => createApp(plane.deps(), config);

  function item(id: string, layer: KnowledgeItem['layer'], projectId: string | null): KnowledgeItem {
    return {
      id,
      layer,
      status: 'project_knowledge',
      statement: `statement ${id}`,
      topic: 'agent-path/revision',
      scope: layer === 'global' ? 'reusable' : 'project',
      confidence: 0.6,
      projectId,
      provenance: {
        source: 'agent-path:family-a',
        date: '2026-10-20T00:00:00.000Z',
        verificationStatus: 'unverified',
      },
      tags: ['t1'],
      retrievalScore: 0,
      createdAt: '2026-10-20T00:00:00.000Z',
      lastVerifiedAt: null,
      supersededBy: null,
      deprecated: false,
      stale: false,
      contentHash: id,
      evidence: [],
      failure: null,
      decision: null,
    };
  }

  it('lists the shared layers with the project’s own, and no embedding', async () => {
    plane.knowledgeItems.push(
      item('g1', 'global', null),
      item('p1', 'project', 'p1'),
      item('p2', 'project', 'p2'),
    );
    expect((await appWith().request('/api/knowledge')).status).toBe(401);
    const body = KnowledgeListSchema.parse(
      await (await appWith().request('/api/knowledge?projectId=p1', { headers: auth })).json(),
    );
    expect(body.projectId).toBe('p1');
    expect(body.items.map((entry) => entry.id).sort()).toEqual(['g1', 'p1']);
    expect(body.items[0]).not.toHaveProperty('retrievalScore');
    expect(body.items[0]).toMatchObject({ provenanceSource: 'agent-path:family-a', hasFailure: false });
  });

  it('answers with the shared layers only when no project is named', async () => {
    plane.knowledgeItems.push(item('g1', 'global', null), item('p1', 'project', 'p1'));
    const body = KnowledgeListSchema.parse(
      await (await appWith().request('/api/knowledge', { headers: auth })).json(),
    );
    expect(body.projectId).toBeNull();
    expect(body.items.map((entry) => entry.id)).toEqual(['g1']);
  });

  it('refuses a project id that is not an id', async () => {
    expect(
      (await appWith().request('/api/knowledge?projectId=a%20b', { headers: auth })).status,
    ).toBe(400);
  });
});

describe('system health', () => {
  const config = { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 };

  it('reports which measurements it could take, and does not invent a queue', async () => {
    const response = await createApp(plane.deps(), config).request('/api/system/health', {
      headers: auth,
    });
    expect(response.status).toBe(200);
    const health = SystemHealthSchema.parse(await response.json());
    expect(health).toMatchObject({
      ok: true,
      database: { ok: true, detail: null },
      // No queue configured is reported as null, not as an idle queue.
      queue: null,
      killSwitches: { engaged: 0, global: null },
      alerts: { unacked: 0 },
    });
    expect(health.console.built).toBe(false);
  });

  it('turns not-ready into a health answer that says so, not a 500', async () => {
    const response = await createApp(
      { ...plane.deps(), ready: () => Promise.reject(new Error('db down')) },
      config,
    ).request('/api/system/health', { headers: auth });
    expect(response.status).toBe(200);
    const health = SystemHealthSchema.parse(await response.json());
    expect(health.ok).toBe(false);
    expect(health.database.ok).toBe(false);
    expect(health.database.detail).toMatch(/db down/);
  });

  it('counts an engaged global kill switch as not operational, and lists unacked alerts', async () => {
    await plane.set({ scope: 'global', scopeRef: null, enabled: true, reason: 'incident' });
    await plane.append({ actor: 'system', type: 'alert.raised', payload: { rule: 'r' } });
    const health = SystemHealthSchema.parse(
      await (
        await createApp(plane.deps(), config).request('/api/system/health', { headers: auth })
      ).json(),
    );
    expect(health.ok).toBe(false);
    expect(health.killSwitches.engaged).toBe(1);
    expect(health.killSwitches.global).toMatchObject({ scope: 'global', enabled: true });
    expect(health.alerts.unacked).toBe(1);
  });

  it('reports the queue depth the queue actually answers with', async () => {
    const response = await createApp(
      { ...plane.deps(), queue: { counts: () => Promise.resolve({ waiting: 3, active: 1, failed: 2 }) } },
      config,
    ).request('/api/system/health', { headers: auth });
    expect(SystemHealthSchema.parse(await response.json()).queue).toEqual({
      waiting: 3,
      active: 1,
      failed: 2,
    });
  });

  it('reports an unreachable queue as null rather than as an empty one', async () => {
    const response = await createApp(
      { ...plane.deps(), queue: { counts: () => Promise.reject(new Error('redis down')) } },
      config,
    ).request('/api/system/health', { headers: auth });
    expect(SystemHealthSchema.parse(await response.json()).queue).toBeNull();
  });

  it('names the worker subsystems the deployment registers', async () => {
    const response = await createApp(
      { ...plane.deps(), subsystems: () => ['agent path'] },
      config,
    ).request('/api/system/health', { headers: auth });
    expect(SystemHealthSchema.parse(await response.json()).subsystems).toEqual(['agent path']);
  });
});

describe('settings', () => {
  const config = { token: TOKEN, operator: 'operator', operatorRoles: ['deployer'], corsOrigin: null, streamPollMs: 100 };
  const settings = {
    operator: { name: 'operator', roles: ['deployer'] },
    models: {
      provider: 'openai',
      name: 'deepseek/deepseek-v4.1-flash',
      baseUrlHost: 'api.commandcode.ai',
      priceInPerMillion: 0.03,
      priceOutPerMillion: 0.12,
      priceCachedInPerMillion: null,
      costCapUsd: 1,
    },
    review: null,
    families: { coder: 'deepseek', reviewer: null },
    policy: { allowedActions: ['read', 'write'] },
    sandbox: { docker: true, image: 'node:22-alpine', egressHosts: ['registry.npmjs.org'] },
    paths: { agentWorkspaceRoot: 'C:/ws', phaseArtifactRoot: null },
  };

  it('serves the effective non-secret configuration', async () => {
    expect((await createApp(plane.deps(), config).request('/api/settings')).status).toBe(401);
    const response = await createApp(plane.deps(), config, {}).request('/api/settings', {
      headers: auth,
    });
    // No assembler configured: the deployment exposes nothing rather than inventing it.
    expect(response.status).toBe(404);

    const withSettings = createApp(
      { ...plane.deps(), settings: () => Promise.resolve(settings) },
      config,
    );
    const served = SettingsSchema.parse(
      await (await withSettings.request('/api/settings', { headers: auth })).json(),
    );
    expect(served).toEqual(settings);
  });

  it('never serves a secret, even one smuggled into a field', async () => {
    const leaky = {
      ...settings,
      models: { ...settings.models, name: 'model with Bearer sk_live_51Habc9xyz inside' },
    };
    const response = await createApp(
      { ...plane.deps(), settings: () => Promise.resolve(leaky) },
      config,
    ).request('/api/settings', { headers: auth });
    const text = await response.text();
    expect(text).not.toContain('sk_live_51Habc9xyz');
    expect(text).toContain('[redacted]');
  });
});

/** A stored deployment record, in the shape the API serves. */
function deployment(overrides: Partial<Deployment> = {}): Deployment {
  return {
    deploymentId: 'dep-1',
    runId: 'run-built',
    target: { projectId: 'slugify-live', environment: 'staging', service: 'product' },
    release: {
      releaseId: 'rel-1',
      artifactId: 'buildasaas-products/slugify-live/product:rel-1',
      digest: 'a'.repeat(64),
      source: 'buildasaas-products/slugify-live/product:rel-1',
      verification: { passed: true, reference: 'review:h' },
    },
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state: 'succeeded',
    reason: 'verified',
    provider: 'docker-compose',
    providerDeploymentId: 'container-1',
    endpoint: { host: '127.0.0.1', port: 54_231 },
    findings: [],
    verification: { outcome: 'verified', checks: [] },
    createdAt: '2026-12-05T10:00:00.000Z',
    updatedAt: '2026-12-05T10:00:05.000Z',
    ...overrides,
  };
}

describe('deploying a run', () => {
  const config = { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 };
  // A run that finished and was accepted: the only kind this route will ship.
  const built: RunRecord = {
    runId: 'run-built',
    kind: 'build',
    actor: 'operator',
    productId: 'slugify-live',
    status: 'succeeded',
    attempt: 1,
    reason: null,
    requestedAt: '2026-12-04T16:02:34.000Z',
    startedAt: '2026-12-04T16:02:35.000Z',
    finishedAt: '2026-12-04T16:03:00.000Z',
  };

  function withRun(record: RunRecord = built): void {
    plane.runRecords.set(record.runId, record);
    build();
  }

  it('enqueues one run whose two stages build and then deploy that run\'s image', async () => {
    withRun();
    const response = await app.request('/api/runs/run-built/deploy', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ service: 'product', environment: 'staging' }),
    });
    expect(response.status).toBe(202);
    const created = (await response.json()) as { runId: string; sourceRunId: string; productId: string };
    expect(created.sourceRunId).toBe('run-built');
    expect(created.productId).toBe('slugify-live');

    // One run, two stages, and the second one names the exact resource `DeploymentService` authorizes.
    const started = plane.started.at(-1);
    expect(started?.runId).toBe(created.runId);
    expect(started?.actor).toBe('operator');
    expect(started?.kind).toBe('release');
    expect(started?.productId).toBe('slugify-live');
    expect(started?.stages.map((spec) => [spec.key, spec.action, spec.resource])).toEqual([
      ['build-image', 'write', 'image'],
      ['deploy', 'deploy', 'slugify-live:staging'],
    ]);
    // `fromRun` is what stops a caller supplying a release: the deploy reads the image the build recorded.
    expect(started?.stages[1]?.params).toMatchObject({ fromRun: true, sourceRun: 'run-built' });
    expect(started?.stages[1]?.params).not.toHaveProperty('release');
  });

  it('refuses a run that did not succeed, and names its status rather than queueing a doomed job', async () => {
    withRun({ ...built, runId: 'run-failed', status: 'failed', reason: 'stage test failed' });
    const response = await app.request('/api/runs/run-failed/deploy', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ service: 'product', environment: 'staging' }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ status: 'failed', reason: 'stage test failed' });
    expect(plane.started).toHaveLength(0);
  });

  it('answers 404 for an unknown run and 400 for a run belonging to no project', async () => {
    withRun();
    expect(
      (
        await app.request('/api/runs/nope/deploy', {
          method: 'POST',
          headers: json,
          body: JSON.stringify({ service: 'product', environment: 'staging' }),
        })
      ).status,
    ).toBe(404);

    withRun({ ...built, runId: 'run-orphan', productId: null });
    const orphan = await app.request('/api/runs/run-orphan/deploy', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ service: 'product', environment: 'staging' }),
    });
    expect(orphan.status).toBe(400);
    const refusal = (await orphan.json()) as { error: string };
    expect(refusal.error).toContain('product id');
  });

  it('reads a run\'s deployments and one deployment by id, 404 for an unknown run', async () => {
    withRun();
    plane.deploymentRecords.set('dep-1', deployment());
    expect(
      (await app.request('/api/runs/run-built/deployments', { headers: auth })).status,
    ).toBe(200);
    const listed = DeploymentListSchema.parse(
      await (await app.request('/api/runs/run-built/deployments', { headers: auth })).json(),
    );
    expect(listed.deployments.map((record) => record.deploymentId)).toEqual(['dep-1']);

    const one = DeploymentSchema.parse(
      await (await app.request('/api/deployments/dep-1', { headers: auth })).json(),
    );
    expect(one.state).toBe('succeeded');
    expect(one.endpoint).toEqual({ host: '127.0.0.1', port: 54_231 });
    expect((await app.request('/api/deployments/nope', { headers: auth })).status).toBe(404);
    expect((await app.request('/api/runs/nope/deployments', { headers: auth })).status).toBe(404);

    // Without deployment wiring the routes say so rather than returning an empty list.
    const unwiredDeps = plane.deps();
    delete unwiredDeps.deployments;
    delete unwiredDeps.products;
    const unwired = createApp(unwiredDeps, config);
    expect((await unwired.request('/api/deployments/dep-1', { headers: auth })).status).toBe(404);

    // A product's deployments, which is what the console reads: a deployment belongs to the product, not
    // to the run that requested it, because a deploy starts its own release run.
    const byProject = DeploymentListSchema.parse(
      await (
        await app.request('/api/projects/slugify-live/deployments', { headers: auth })
      ).json(),
    );
    expect(byProject.deployments.map((record) => record.deploymentId)).toEqual(['dep-1']);
    // A project with no deployments is an empty list, not a 404: a project id is derived, not an entity.
    const emptyProject = DeploymentListSchema.parse(
      await (await app.request('/api/projects/other/deployments', { headers: auth })).json(),
    );
    expect(emptyProject.deployments).toEqual([]);
  });
});
