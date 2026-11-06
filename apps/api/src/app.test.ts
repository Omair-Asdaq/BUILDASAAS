import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ApprovalRecord } from '@buildasaas/approvals';
import { ApprovalSchema, CancelRunResultSchema, RunListSchema, RunSchema } from '@buildasaas/contracts';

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

function build(roles: string[] = [], projectIds?: readonly string[]): void {
  app = createApp(plane.deps(), {
    token: TOKEN,
    operator: 'operator',
    operatorRoles: roles,
    ...(projectIds === undefined ? {} : { projectIds }),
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
    for (const path of [
      '/api/runs',
      '/api/approvals',
      '/api/kill-switch',
      '/api/alerts',
      '/api/stream',
      '/api/recovery/stalled',
    ]) {
      expect((await app.request(path)).status, path).toBe(401);
      expect((await app.request(path, { headers: { Authorization: 'Bearer wrong' } })).status, path).toBe(401);
    }
  });

  it('refuses credentials in query strings, including on the stream', async () => {
    expect((await app.request(`/api/runs?token=${TOKEN}`)).status).toBe(401);
    expect((await app.request(`/api/stream?token=${TOKEN}&since=invalid`)).status).toBe(401);
  });

  it('allows the stream resume header in an explicitly configured CORS preflight', async () => {
    app = createApp(plane.deps(), {
      token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: 'https://operator.example', streamPollMs: 100,
    });
    const response = await app.request('/api/stream', {
      method: 'OPTIONS',
      headers: { Origin: 'https://operator.example', 'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization,last-event-id' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('last-event-id');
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
  it('rejects duplicate stage keys before starting a run', async () => {
    const response = await app.request('/api/runs', { method: 'POST', headers: json,
      body: JSON.stringify({ kind: 'build', stages: [stage, { ...stage, params: { different: true } }] }),
    });
    expect(response.status).toBe(400);
    expect(plane.started).toHaveLength(0);
  });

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

  it('enforces the operator project allowlist before writing a run', async () => {
    build([], ['product-a']);

    const owned = await app.request('/api/runs', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ kind: 'build', productId: 'product-a', stages: [stage] }),
    });
    expect(owned.status).toBe(202);

    const foreign = await app.request('/api/runs', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ kind: 'build', productId: 'product-b', stages: [stage] }),
    });
    expect(foreign.status).toBe(403);

    const missing = await app.request('/api/runs', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ kind: 'build', stages: [stage] }),
    });
    expect(missing.status).toBe(400);

    expect(plane.started).toHaveLength(1);
    expect(plane.started[0]?.productId).toBe('product-a');
  });

  it('refuses a repeated run id instead of enqueueing it twice', async () => {
    const body = JSON.stringify({ runId: 'run-x', kind: 'build', stages: [stage] });
    expect((await app.request('/api/runs', { method: 'POST', headers: json, body })).status).toBe(202);
    expect((await app.request('/api/runs', { method: 'POST', headers: json, body })).status).toBe(409);
    expect(plane.started).toHaveLength(1);
  });

  it('accepts only one of two concurrent submissions sharing an ID', async () => {
    const body = JSON.stringify({ runId: 'run-race', kind: 'build', stages: [stage] });
    const responses = await Promise.all([
      app.request('/api/runs', { method: 'POST', headers: json, body }),
      app.request('/api/runs', { method: 'POST', headers: json, body }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([202, 409]);
    expect(plane.started).toHaveLength(1);
  });

  it('answers 404 for an unknown run, never a synthesized pending', async () => {
    expect((await app.request('/api/runs/nope', { headers: auth })).status).toBe(404);
    expect((await app.request('/api/runs/nope/events', { headers: auth })).status).toBe(404);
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

  it('rejects an externally submitted escalation without deciding or auditing the approval', async () => {
    plane.approvalRecords.set('ap-1', approval());
    const before = plane.eventRows.length;
    expect((await decide('ap-1', { outcome: 'escalated', rationale: 'pretend timeout' })).status).toBe(400);
    expect(plane.getApproval('ap-1')?.decidedAt).toBeNull();
    expect(plane.eventRows).toHaveLength(before);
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

describe('recovery desk', () => {
  const stalled = {
    runId: 'run-stalled',
    stageKey: 'code',
    effectKey: 'write:src/add.mjs',
    detail: 'write',
    claimedAt: new Date().toISOString(),
    ownerToken: 'owner-a',
  };

  /** An unfinished run, dated in the past as a row read back from Postgres would be. */
  function bindRun(runId: string): void {
    plane.runRecords.set(runId, {
      runId,
      kind: 'build',
      actor: 'operator',
      productId: null,
      status: 'pending',
      attempt: null,
      reason: null,
      requestedAt: new Date(Date.now() - 60_000).toISOString(),
      startedAt: null,
      finishedAt: null,
      cancelRequestedAt: null,
    });
  }

  it('lists unfinished runs and stalled claims without changing anything', async () => {
    bindRun('run-stalled');
    plane.stalledEffects.push(stalled);

    const before = plane.eventRows.length;
    const response = await app.request('/api/recovery/stalled', { headers: auth });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      runs: { runId: string; status: string }[];
      effects: { effectKey: string; ownerToken: string | null }[];
    };
    expect(body.runs).toEqual([expect.objectContaining({ runId: 'run-stalled', status: 'pending' })]);
    expect(body.effects).toEqual([expect.objectContaining({ effectKey: 'write:src/add.mjs', ownerToken: 'owner-a' })]);
    expect(plane.eventRows).toHaveLength(before);
  });

  it('pages the stalled-claim worklist and reports the next offset', async () => {
    plane.stalledEffects.push(
      stalled,
      { ...stalled, effectKey: 'write:src/second.mjs' },
      { ...stalled, effectKey: 'write:src/third.mjs' },
    );

    const first = (await (
      await app.request('/api/recovery/stalled?limit=1&offset=0', { headers: auth })
    ).json()) as { effects: { effectKey: string }[]; nextOffset: number | null };
    expect(first.effects.map((effect) => effect.effectKey)).toEqual(['write:src/add.mjs']);
    expect(first.nextOffset).toBe(1);

    const second = (await (
      await app.request('/api/recovery/stalled?limit=1&offset=1', { headers: auth })
    ).json()) as { effects: { effectKey: string }[]; nextOffset: number | null };
    expect(second.effects.map((effect) => effect.effectKey)).toEqual(['write:src/second.mjs']);
    expect(second.nextOffset).toBe(2);

    const last = (await (
      await app.request('/api/recovery/stalled?limit=2&offset=2', { headers: auth })
    ).json()) as { effects: { effectKey: string }[]; nextOffset: number | null };
    expect(last.effects).toHaveLength(1);
    expect(last.nextOffset).toBeNull();
  });

  it('refuses a malformed worklist query', async () => {
    expect((await app.request('/api/recovery/stalled?limit=0', { headers: auth })).status).toBe(400);
    expect((await app.request('/api/recovery/stalled?olderThanMs=-5', { headers: auth })).status).toBe(400);
    expect((await app.request('/api/recovery/stalled?offset=-1', { headers: auth })).status).toBe(400);
    expect((await app.request('/api/recovery/stalled?offset=1.5', { headers: auth })).status).toBe(400);
  });

  it('refuses a hand-set verdict with no attestation that the work stopped', async () => {
    bindRun('run-stalled');
    const resolve = (body: unknown): Promise<Response> =>
      Promise.resolve(
        app.request('/api/runs/run-stalled/resolution', { method: 'POST', headers: json, body: JSON.stringify(body) }),
      );

    // `workStopped` is a literal true: omitting it, or saying false, is not a verdict.
    expect((await resolve({ status: 'unresolved', reason: 'assumed dead' })).status).toBe(400);
    expect(
      (
        await resolve({
          status: 'unresolved',
          reason: 'assumed dead',
          evidence: { workStopped: false, reference: 'OPS-1' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await resolve({ status: 'unresolved', reason: 'assumed dead', evidence: { workStopped: true, reference: '' } })
      ).status,
    ).toBe(400);
    expect((await plane.get('run-stalled'))?.status).toBe('pending');
  });

  it('does not let an operator declare success, or resolve an unknown run', async () => {
    bindRun('run-stalled');
    const body = { status: 'succeeded', reason: 'fine', evidence: { workStopped: true, reference: 'OPS-1' } };
    const refused = await app.request('/api/runs/run-stalled/resolution', {
      method: 'POST',
      headers: json,
      body: JSON.stringify(body),
    });
    expect(refused.status).toBe(400);

    const unknown = await app.request('/api/runs/no-such-run/resolution', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ status: 'unresolved', reason: 'gone', evidence: { workStopped: true, reference: 'OPS-1' } }),
    });
    expect(unknown.status).toBe(404);
  });

  it('records the verdict with the operator as actor, and refuses a second one', async () => {
    bindRun('run-stalled');
    plane.stalledEffects.push(stalled);
    const resolve = (reason: string): Promise<Response> =>
      Promise.resolve(
        app.request('/api/runs/run-stalled/resolution', {
          method: 'POST',
          headers: json,
          body: JSON.stringify({
            status: 'unresolved',
            reason,
            evidence: { workStopped: true, reference: 'OPS-4821' },
          }),
        }),
      );

    const first = await resolve('worker host destroyed; effect outcome unknown');
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      outcome: 'resolved',
      runId: 'run-stalled',
      status: 'unresolved',
      stalledEffects: 1,
    });
    expect(plane.eventRows.at(-1)).toMatchObject({
      type: 'run.recovery_resolved',
      actor: 'operator',
      payload: { runId: 'run-stalled', evidence: { workStopped: true, reference: 'OPS-4821' } },
    });
    // The claim is untouched: no completion, no release, no new owner.
    expect(plane.stalledEffects).toEqual([stalled]);

    expect((await resolve('second attempt')).status).toBe(409);
  });

  it('escalates a stalled claim without touching it, and answers an unknown claim with 404', async () => {
    plane.stalledEffects.push(stalled);
    const escalate = (effectKey: string): Promise<Response> =>
      Promise.resolve(
        app.request('/api/runs/run-stalled/claim-escalation', {
          method: 'POST',
          headers: json,
          body: JSON.stringify({
            stageKey: 'code',
            effectKey,
            reason: 'check the provider console',
            evidence: { workStopped: true, reference: 'OPS-claim' },
          }),
        }),
      );

    const escalated = await escalate('write:src/add.mjs');
    expect(escalated.status).toBe(200);
    expect(await escalated.json()).toEqual({ runId: 'run-stalled', outcome: 'escalated', ownerToken: 'owner-a' });
    expect(plane.eventRows.at(-1)).toMatchObject({ type: 'effect.claim_escalated', actor: 'operator' });
    expect(plane.stalledEffects).toEqual([stalled]);

    expect((await escalate('write:other')).status).toBe(404);
  });
});

describe('claim resolution', () => {
  const claim = {
    runId: 'run-claim',
    stageKey: 'code',
    effectKey: 'write:src/add.mjs',
    detail: 'write',
    claimedAt: new Date().toISOString(),
    ownerToken: 'owner-a',
  };

  /** One call, as the operator's console makes it. */
  const resolve = (body: unknown, runId = claim.runId): Promise<Response> =>
    Promise.resolve(
      app.request(`/api/runs/${runId}/claim-resolution`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify(body),
      }),
    );

  const applied = (): Record<string, unknown> => ({
    stageKey: claim.stageKey,
    effectKey: claim.effectKey,
    outcome: 'applied',
    evidence: { reference: 'PROVIDER-7781', detail: 'the provider shows the charge' },
  });

  beforeEach(() => {
    plane.stalledEffects.push(claim);
  });

  it('requires the operator token and refuses a body that is not a resolution', async () => {
    expect(
      (
        await app.request(`/api/runs/${claim.runId}/claim-resolution`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(applied()),
        })
      ).status,
    ).toBe(401);

    // `unknown` is not a resolution, an empty reference is not evidence, and no extra fields.
    expect((await resolve({ ...applied(), outcome: 'unknown' })).status).toBe(400);
    expect((await resolve({ ...applied(), evidence: { reference: '  ' } })).status).toBe(400);
    expect((await resolve({ ...applied(), evidence: {} })).status).toBe(400);
    expect((await resolve({ ...applied(), reason: 'because' })).status).toBe(400);
    expect((await resolve({ stageKey: 'code', effectKey: 'x', outcome: 'applied' })).status).toBe(400);
    expect(plane.claimResolutions).toHaveLength(0);
  });

  it('records an applied confirmation with the operator as actor and its evidence in the chain', async () => {
    const response = await resolve(applied());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      runId: claim.runId,
      outcome: 'applied',
      result: 'applied',
      actor: 'operator',
      evidence: { reference: 'PROVIDER-7781', detail: 'the provider shows the charge' },
    });

    expect(plane.stalledEffects).toHaveLength(0);
    const resolved = plane.eventRows.filter((event) => event.type === 'effect.claim_resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ actor: 'operator' });
    expect(resolved[0]?.payload).toMatchObject({
      runId: claim.runId,
      stageKey: claim.stageKey,
      effectKey: claim.effectKey,
      outcome: 'applied',
      result: 'applied',
    });
    // No row was removed, so nothing may read as re-armed.
    expect(plane.eventRows.some((event) => event.type === 'effect.claim_rearmed')).toBe(false);

    // A second confirmation is idempotent: the same answer, one more recorded attestation.
    expect((await resolve(applied())).status).toBe(200);
    expect(await (await resolve(applied())).json()).toMatchObject({ result: 'already-applied' });
  });

  it('re-arms on a not-applied confirmation and records both events', async () => {
    const response = await resolve({
      ...applied(),
      outcome: 'not-applied',
      evidence: { reference: 'RECON-90210', detail: 'reconciliation query finds no charge' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: 'not-applied', result: 'rearmed' });
    expect(plane.stalledEffects).toHaveLength(0);

    const types = plane.eventRows.map((event) => event.type);
    expect(types.filter((type) => type === 'effect.claim_resolved')).toHaveLength(1);
    expect(types.filter((type) => type === 'effect.claim_rearmed')).toHaveLength(1);
    expect(plane.eventRows.at(-1)?.payload).toMatchObject({
      runId: claim.runId,
      stageKey: claim.stageKey,
      effectKey: claim.effectKey,
      evidence: { reference: 'RECON-90210' },
    });
  });

  it('answers an unknown claim with 404 and an applied one with 409 rather than re-arming', async () => {
    expect((await resolve(applied(), 'run-other')).status).toBe(404);

    // Applied first, then attested as not-applied: the applied record stands and nothing is removed.
    expect((await resolve(applied())).status).toBe(200);
    const contradicted = await resolve({
      ...applied(),
      outcome: 'not-applied',
      evidence: { reference: 'RECON-1' },
    });
    expect(contradicted.status).toBe(409);
    const body = (await contradicted.json()) as {
      error: string;
      resolution: { outcome: string; result: string };
    };
    expect(body.error).toContain('already applied');
    expect(body.resolution).toMatchObject({ outcome: 'not-applied', result: 'already-applied' });
    expect(plane.eventRows.some((event) => event.type === 'effect.claim_rearmed')).toBe(false);
  });
});

describe('cancellation', () => {
  /** A run this API has a record of, dated as a row read back from Postgres would be. */
  function bindRun(runId: string, status: 'pending' | 'running' | 'succeeded' = 'running'): void {
    plane.runRecords.set(runId, {
      runId,
      kind: 'build',
      actor: 'operator',
      productId: null,
      status,
      attempt: status === 'pending' ? null : 0,
      reason: null,
      requestedAt: new Date(Date.now() - 60_000).toISOString(),
      startedAt: status === 'pending' ? null : new Date(Date.now() - 30_000).toISOString(),
      finishedAt: null,
      cancelRequestedAt: null,
    });
  }

  const cancel = (runId: string, body?: unknown): Promise<Response> =>
    Promise.resolve(
      app.request(`/api/runs/${runId}/cancel`, {
        method: 'POST',
        headers: json,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  it('refuses a request with no token', async () => {
    bindRun('run-cancel');
    const response = await app.request('/api/runs/run-cancel/cancel', { method: 'POST' });
    expect(response.status).toBe(401);
    expect(plane.cancelIntents.size).toBe(0);
  });

  it('records an intent for a run that is still open, with its audit event', async () => {
    bindRun('run-cancel');
    const response = await cancel('run-cancel', { reason: 'the brief changed' });

    expect(response.status).toBe(202);
    const body = (await response.json()) as { runId: string; status: string; cancelRequestedAt: string };
    expect(CancelRunResultSchema.safeParse(body).success).toBe(true);
    expect(body.runId).toBe('run-cancel');
    expect(body.status).toBe('cancel_requested');

    // The intent is recorded as the operator and on the run record; the audit entry names it.
    expect(plane.cancelIntents.get('run-cancel')).toMatchObject({
      runId: 'run-cancel',
      by: 'operator',
      reason: 'the brief changed',
    });
    expect((await plane.get('run-cancel'))?.cancelRequestedAt).toBe(body.cancelRequestedAt);
    expect(plane.eventRows.at(-1)).toMatchObject({
      type: 'run.cancel_requested',
      actor: 'operator',
      payload: { runId: 'run-cancel', by: 'operator', reason: 'the brief changed' },
    });
    // A request, not an outcome: the run's status is untouched and no claim was recorded.
    expect((await plane.get('run-cancel'))?.status).toBe('running');
    expect(plane.stalledEffects).toEqual([]);
  });

  it('accepts an absent body and refuses one that does not match', async () => {
    bindRun('run-cancel');
    expect((await cancel('run-cancel')).status).toBe(202);
    expect(plane.cancelIntents.get('run-cancel')?.reason).toBeNull();

    bindRun('run-other');
    expect((await cancel('run-other', { reason: '' })).status).toBe(400);
    expect((await cancel('run-other', { reason: 'x', actor: 'admin' })).status).toBe(400);
    expect(plane.cancelIntents.has('run-other')).toBe(false);
  });

  it('is idempotent: a second request answers 200 with the intent already recorded', async () => {
    bindRun('run-cancel');
    const first = await cancel('run-cancel', { reason: 'stop' });
    const firstBody = (await first.json()) as { cancelRequestedAt: string };
    const second = await cancel('run-cancel');

    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { cancelRequestedAt: string };
    expect(secondBody.cancelRequestedAt).toBe(firstBody.cancelRequestedAt);
    // One intent, one audit record: a repeated request is not a second fact.
    expect(plane.eventRows.filter((event) => event.type === 'run.cancel_requested')).toHaveLength(1);
    expect(plane.eventRows.at(-1)?.type).toBe('run.cancel_requested');
  });

  it('answers 404 for a run it has no record of, and writes nothing', async () => {
    const before = plane.eventRows.length;
    expect((await cancel('no-such-run', { reason: 'stop' })).status).toBe(404);
    expect(plane.eventRows).toHaveLength(before);
    expect(plane.cancelIntents.size).toBe(0);
  });

  it('refuses to cancel a run whose verdict is already written', async () => {
    bindRun('run-done', 'succeeded');
    const before = plane.eventRows.length;
    const response = await cancel('run-done', { reason: 'too late' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'run already terminal', status: 'succeeded' });
    expect(plane.eventRows).toHaveLength(before);
    expect(plane.cancelIntents.size).toBe(0);
  });
});

describe('reservation holds', () => {
  const evidence = { reference: 'PROVIDER-7781' };
  const settle = (id: string, body: unknown): Promise<Response> =>
    Promise.resolve(
      app.request(`/api/model/reservations/${id}/settle`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify(body),
      }),
    );
  const release = (id: string, body: unknown): Promise<Response> =>
    Promise.resolve(
      app.request(`/api/model/reservations/${id}/release`, {
        method: 'POST',
        headers: json,
        body: JSON.stringify(body),
      }),
    );
  const auditTypes = (): string[] =>
    plane.eventRows.map((event) => event.type).filter((type) => type.startsWith('model.reservation_'));

  it('does not close a hold when writing its audit event fails', async () => {
    for (const action of ['settle', 'release'] as const) {
      const id = `audit-failure-${action}`;
      plane.seedReservation({ id });
      const append = vi.spyOn(plane, 'append').mockRejectedValueOnce(new Error('audit unavailable'));
      const response = action === 'settle'
        ? await settle(id, { actualTokens: 1, actualUsd: 0.01, evidence })
        : await release(id, { evidence });
      expect(response.status).toBe(500);
      expect(plane.reservationHolds.get(id)?.status).toBe('open');
      append.mockRestore();
    }
  });

  it('requires the operator token on every reservation route', async () => {
    const hold = plane.seedReservation({ id: 'hold-auth' });
    expect((await app.request('/api/model/reservations')).status).toBe(401);
    expect(
      (
        await app.request(`/api/model/reservations/${hold.id}/settle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ actualTokens: 1, actualUsd: 0.1, evidence }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request(`/api/model/reservations/${hold.id}/release`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ evidence }),
        })
      ).status,
    ).toBe(401);
    expect(plane.reservationHolds.get(hold.id)?.status).toBe('open');
    expect(auditTypes()).toEqual([]);
  });

  it('lists the holds, filtered and paged, and changes nothing', async () => {
    const open = plane.seedReservation({
      id: 'hold-open',
      route: 'anthropic|claude-x',
      provider: 'anthropic',
      model: 'claude-x',
      runId: 'run-9',
      stage: 'code',
    });
    plane.seedReservation({
      id: 'hold-settled',
      status: 'settled',
      actualTokens: 5,
      actualUsd: 0.05,
      settledAt: new Date().toISOString(),
    });
    plane.seedReservation({
      id: 'hold-released',
      status: 'released',
      settledAt: new Date().toISOString(),
    });

    const response = await app.request('/api/model/reservations', { headers: auth });
    expect(response.status).toBe(200);
    const listed = (await response.json()) as {
      holds: { id: string; status: string; route: string; runId: string | null }[];
    };
    // Oldest first, and every status is visible: this is the worklist, not just the open holds.
    expect(listed.holds.map((hold) => [hold.id, hold.status])).toEqual([
      ['hold-open', 'open'],
      ['hold-settled', 'settled'],
      ['hold-released', 'released'],
    ]);
    expect(listed.holds[0]).toMatchObject({ route: 'anthropic|claude-x', runId: 'run-9' });

    const settledOnly = (await (
      await app.request('/api/model/reservations?status=settled', { headers: auth })
    ).json()) as { holds: { id: string }[] };
    expect(settledOnly.holds.map((hold) => hold.id)).toEqual(['hold-settled']);

    const page = (await (
      await app.request('/api/model/reservations?limit=1&offset=1', { headers: auth })
    ).json()) as { holds: { id: string }[] };
    expect(page.holds.map((hold) => hold.id)).toEqual(['hold-settled']);

    // Reading is a read: no row moved and nothing was appended.
    expect(plane.reservationHolds.get('hold-open')).toEqual(open);
    expect(auditTypes()).toEqual([]);
  });

  it('refuses a malformed list query', async () => {
    const list = (query: string): Promise<Response> =>
      Promise.resolve(app.request(`/api/model/reservations${query}`, { headers: auth }));

    expect((await list('?status=forgotten')).status).toBe(400);
    expect((await list('?limit=0')).status).toBe(400);
    expect((await list('?limit=1001')).status).toBe(400);
    expect((await list('?limit=abc')).status).toBe(400);
    expect((await list('?offset=-1')).status).toBe(400);
    expect((await list('?offset=1.5')).status).toBe(400);
    // The bounds a caller may ask for are still answered.
    expect((await list('?status=open&limit=1&offset=0')).status).toBe(200);
  });

  it('settles an open hold with its actuals and evidence, as the operator, touching no other row', async () => {
    plane.seedReservation({
      id: 'hold-target',
      route: 'anthropic|claude-x',
      provider: 'anthropic',
      model: 'claude-x',
      runId: 'run-9',
      stage: 'code',
    });
    const bystander = plane.seedReservation({
      id: 'hold-bystander',
      route: 'openai|fixture/bystander',
      model: 'fixture/bystander',
    });

    const response = await settle('hold-target', {
      actualTokens: 432,
      actualUsd: 0.1875,
      evidence: { ...evidence, detail: 'the provider console shows the charge' },
    });
    expect(response.status).toBe(200);
    // The updated hold, with what happened to it: the estimate is still the estimate.
    expect(await response.json()).toMatchObject({
      id: 'hold-target',
      status: 'settled',
      route: 'anthropic|claude-x',
      estimatedTokens: 100,
      actualTokens: 432,
      actualUsd: 0.1875,
      runId: 'run-9',
      stage: 'code',
    });
    expect(plane.reservationHolds.get('hold-target')?.settledAt).not.toBeNull();

    // The audit record names the configured operator, the hold, its route, the actuals and the evidence.
    expect(plane.eventRows.at(-1)).toMatchObject({
      type: 'model.reservation_settled',
      actor: 'operator',
      payload: {
        id: 'hold-target',
        route: 'anthropic|claude-x',
        actualTokens: 432,
        actualUsd: 0.1875,
        evidence: { reference: 'PROVIDER-7781', detail: 'the provider console shows the charge' },
      },
    });
    expect(auditTypes()).toEqual(['model.reservation_settled']);

    // Exactly one row moved. The other hold is byte-identical to how it was seeded.
    expect(plane.reservationHolds.get('hold-bystander')).toEqual(bystander);
  });

  it('releases an open hold for an attempt that never reached the provider, and records no numbers', async () => {
    plane.seedReservation({
      id: 'hold-release',
      route: 'openai|fixture/release',
      model: 'fixture/release',
    });
    const bystander = plane.seedReservation({
      id: 'hold-bystander',
      route: 'openai|fixture/bystander',
      model: 'fixture/bystander',
    });

    const response = await release('hold-release', {
      evidence: { reference: 'OPS-4821', detail: 'the request never left the host' },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: 'hold-release',
      status: 'released',
      actualTokens: null,
      actualUsd: null,
    });
    expect(plane.reservationHolds.get('hold-release')?.settledAt).not.toBeNull();

    expect(plane.eventRows.at(-1)).toMatchObject({
      type: 'model.reservation_released',
      actor: 'operator',
      payload: {
        id: 'hold-release',
        route: 'openai|fixture/release',
        evidence: { reference: 'OPS-4821', detail: 'the request never left the host' },
      },
    });
    // A release states nothing was spent, so the record carries no amount at all.
    expect(plane.eventRows.at(-1)?.payload).not.toHaveProperty('actualTokens');
    expect(plane.eventRows.at(-1)?.payload).not.toHaveProperty('actualUsd');
    expect(plane.reservationHolds.get('hold-bystander')).toEqual(bystander);
  });

  it('refuses a hold that already left open with 409, and writes no second audit record', async () => {
    const settled = plane.seedReservation({
      id: 'hold-settled',
      status: 'settled',
      actualTokens: 5,
      actualUsd: 0.05,
      settledAt: new Date().toISOString(),
    });
    const released = plane.seedReservation({
      id: 'hold-released',
      status: 'released',
      settledAt: new Date().toISOString(),
    });

    for (const id of ['hold-settled', 'hold-released']) {
      const settledAgain = await settle(id, { actualTokens: 999, actualUsd: 9.99, evidence });
      expect(settledAgain.status, id).toBe(409);
      expect(await settledAgain.json()).toMatchObject({ error: 'reservation hold is not open' });
      expect((await release(id, { evidence })).status, id).toBe(409);
    }

    // Neither row was rewritten: a terminal hold is refused, never re-settled or handed back.
    expect(plane.reservationHolds.get('hold-settled')).toEqual(settled);
    expect(plane.reservationHolds.get('hold-released')).toEqual(released);
    expect(auditTypes()).toEqual([]);
  });

  it('answers 404 for an unknown hold and writes nothing', async () => {
    const before = plane.eventRows.length;
    expect((await settle('no-such-hold', { actualTokens: 1, actualUsd: 0.1, evidence })).status).toBe(
      404,
    );
    expect((await release('no-such-hold', { evidence })).status).toBe(404);
    expect(plane.eventRows).toHaveLength(before);
    expect(plane.reservationHolds.size).toBe(0);
  });

  it('refuses a body that is not a settlement or a release, and changes nothing', async () => {
    const open = plane.seedReservation({ id: 'hold-open' });

    // No actuals at all, a negative or fractional count, a negative amount, no named evidence.
    expect((await settle('hold-open', { actualUsd: 0.1, evidence })).status).toBe(400);
    expect((await settle('hold-open', { actualTokens: 10, evidence })).status).toBe(400);
    expect((await settle('hold-open', { actualTokens: -1, actualUsd: 0.1, evidence })).status).toBe(
      400,
    );
    expect((await settle('hold-open', { actualTokens: 1.5, actualUsd: 0.1, evidence })).status).toBe(
      400,
    );
    expect((await settle('hold-open', { actualTokens: 10, actualUsd: -0.01, evidence })).status).toBe(
      400,
    );
    expect(
      (await settle('hold-open', { actualTokens: 10, actualUsd: 0.1, evidence: { reference: ' ' } }))
        .status,
    ).toBe(400);
    // The actor is the configured operator, so a body that names one is not a settlement.
    expect(
      (await settle('hold-open', { actualTokens: 10, actualUsd: 0.1, evidence, actor: 'admin' }))
        .status,
    ).toBe(400);

    // A release carries no numbers: it says nothing was spent.
    expect((await release('hold-open', { evidence, actualTokens: 0 })).status).toBe(400);
    expect((await release('hold-open', {})).status).toBe(400);
    expect((await release('hold-open', { evidence: { detail: 'checked' } })).status).toBe(400);

    expect(plane.reservationHolds.get('hold-open')).toEqual(open);
    expect(auditTypes()).toEqual([]);
  });

  it('answers 503 on every reservation route when no store is configured', async () => {
    const deps = plane.deps();
    delete deps.reservations;
    app = createApp(deps, {
      token: TOKEN,
      operator: 'operator',
      operatorRoles: [],
      corsOrigin: null,
      streamPollMs: 100,
    });
    plane.seedReservation({ id: 'hold-unwired' });

    expect((await app.request('/api/model/reservations', { headers: auth })).status).toBe(503);
    expect((await settle('hold-unwired', { actualTokens: 1, actualUsd: 0.1, evidence })).status).toBe(
      503,
    );
    expect((await release('hold-unwired', { evidence })).status).toBe(503);
    // Not a fake pass: nothing was settled and nothing was audited.
    expect(plane.reservationHolds.get('hold-unwired')?.status).toBe('open');
    expect(auditTypes()).toEqual([]);
  });
});

describe('stream', () => {
  it('delivers events after the resume point, each with its sequence as the SSE id', async () => {
    await plane.append({ actor: 'system', type: 'a', payload: {} });
    await plane.append({ actor: 'system', type: 'b', payload: {} });
    const controller = new AbortController();
    const response = await app.request('/api/stream?since=1', { headers: auth, signal: controller.signal });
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
    expect((await app.request('/api/stream?since=abc', { headers: auth })).status).toBe(400);
  });
});
