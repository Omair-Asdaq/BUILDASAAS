import { describe, expect, it } from 'vitest';
import type { ApprovalRecord } from '@buildasaas/approvals';

import { createApp } from './app.js';
import { loadApiConfig } from './config.js';
import { InMemoryControlPlane } from './fakes.js';

const token = 'fixture-token-at-least-24-characters';
const auth = { Authorization: `Bearer ${token}` };

function approval(id: string, runId: string, requiredRoles: string[] = []): ApprovalRecord {
  return { id, runId, stageId: 'review', gateKey: 'review', operations: ['review fixture'], requiredRoles,
    raisedAt: 1, decidedAt: null, outcome: null, actor: null, role: null, rationale: null, latencyMs: null };
}

describe('explicit project-scoped API', () => {
  it('requires a nonempty server-configured allowlist and rejects unknown modes', () => {
    expect(() => loadApiConfig({ API_TOKEN: token, API_ACCESS_SCOPE: 'project' })).toThrow(/API_PROJECT_IDS/);
    expect(() => loadApiConfig({ API_TOKEN: token, API_ACCESS_SCOPE: 'unexpected' })).toThrow(/API_ACCESS_SCOPE/);
    expect(loadApiConfig({ API_TOKEN: token, API_ACCESS_SCOPE: 'project', API_PROJECT_IDS: 'owned' }).accessScope).toBe('project');
    expect(() => createApp(new InMemoryControlPlane().deps(), {
      token, operator: 'scoped', operatorRoles: [], projectIds: [''], accessScope: 'project', corsOrigin: null, streamPollMs: 100,
    })).toThrow(/nonempty project allowlist/);
    const missing = new InMemoryControlPlane().deps();
    missing.events.readByRunScoped = undefined as unknown as typeof missing.events.readByRunScoped;
    expect(() => createApp(missing, { token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'],
      accessScope: 'project', corsOrigin: null, streamPollMs: 100 })).toThrow(/scoped event and approval readers/);
  });

  it('filters before pagination and refuses foreign and unscoped run reads and effects', async () => {
    const plane = new InMemoryControlPlane();
    await plane.startRun({ runId: 'owned', actor: 'fixture', kind: 'build', productId: 'owned', stages: [] });
    await plane.startRun({ runId: 'legacy', actor: 'fixture', kind: 'build', stages: [] });
    await plane.startRun({ runId: 'foreign', actor: 'fixture', kind: 'build', productId: 'foreign', stages: [] });
    await plane.append({ actor: 'fixture', type: 'fixture.secret', payload: { runId: 'foreign', secret: 'foreign-data' } });
    const app = createApp(plane.deps(), {
      token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    const list = await app.request('/api/runs?limit=1', { headers: auth });
    expect((await list.json() as { runs: { runId: string }[] }).runs.map((run) => run.runId)).toEqual(['owned']);
    for (const id of ['foreign', 'legacy', 'missing']) {
      for (const suffix of ['', '/events', '/approvals']) {
        expect((await app.request(`/api/runs/${id}${suffix}`, { headers: auth })).status).toBe(404);
      }
      expect((await app.request(`/api/runs/${id}/cancel`, { method: 'POST', headers: auth })).status).toBe(404);
    }
    expect(plane.runRecords.get('foreign')?.cancelRequestedAt).toBeNull();
    expect((await app.request('/api/runs/owned', { headers: auth })).status).toBe(200);
    expect((await app.request('/api/runs/owned/events', { headers: auth })).status).toBe(200);
    expect((await app.request('/api/runs/owned/cancel', { method: 'POST', headers: auth })).status).toBe(202);
    const stage = { key: 'build', action: 'sandbox_exec', resource: 'repo' };
    for (const [body, status] of [
      [{ kind: 'build', productId: 'foreign', stages: [stage] }, 403],
      [{ kind: 'build', stages: [stage] }, 400],
    ] as const) {
      expect((await app.request('/api/runs', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(status);
    }
    expect((await app.request('/api/runs', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'build', productId: 'owned', stages: [stage] }),
    })).status).toBe(202);
  });

  it('denies unscoped control surfaces in project mode and preserves authentication', async () => {
    const plane = new InMemoryControlPlane();
    const app = createApp(plane.deps(), {
      token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    for (const path of ['/api/stream', '/api/governance/patterns', '/api/kill-switch',
      '/api/alerts', '/api/recovery/stalled', '/api/model/reservations']) {
      expect((await app.request(path, { headers: auth })).status, path).toBe(403);
    }
    for (const path of ['/api/alerts/1/ack', '/api/model/reservations/id/settle',
      '/api/runs/owned/resolution', '/api/runs/owned/claim-resolution', '/api/runs/owned/claim-escalation']) {
      expect((await app.request(path, { method: 'POST', headers: auth })).status, path).toBe(403);
    }
    expect((await app.request('/api/kill-switch', { method: 'PUT', headers: auth })).status).toBe(403);
    expect((await app.request('/api/runs/owned/future-control', { headers: auth })).status).toBe(403);
    expect((await app.request('/api/runs')).status).toBe(401);
  });

  it('lists and decides only owned approvals while preserving role checks', async () => {
    const plane = new InMemoryControlPlane();
    await plane.startRun({ runId: 'owned', actor: 'fixture', kind: 'build', productId: 'owned', stages: [] });
    await plane.startRun({ runId: 'foreign', actor: 'fixture', kind: 'build', productId: 'foreign', stages: [] });
    for (let i = 0; i < 205; i++) plane.approvalRecords.set(`foreign-${i}`, approval(`foreign-${i}`, 'foreign'));
    plane.approvalRecords.set('owned-approval', approval('owned-approval', 'owned'));
    plane.approvalRecords.set('restricted', approval('restricted', 'owned', ['admin']));
    const app = createApp(plane.deps(), {
      token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    const listed = await app.request('/api/approvals', { headers: auth });
    expect(listed.status).toBe(200);
    expect((await listed.json() as { approvals: { id: string }[] }).approvals.map((entry) => entry.id))
      .toEqual(['owned-approval', 'restricted']);
    const decide = (id: string) => app.request(`/api/approvals/${id}/decision`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ outcome: 'approved' }),
    });
    expect((await decide('foreign-0')).status).toBe(404);
    expect(plane.getApproval('foreign-0')?.decidedAt).toBeNull();
    expect((await decide('restricted')).status).toBe(403);
    expect(plane.getApproval('restricted')?.decidedAt).toBeNull();
    expect((await decide('owned-approval')).status).toBe(200);
    expect(plane.getApproval('owned-approval')?.outcome).toBe('approved');
    expect(plane.eventRows.at(-1)?.type).toBe('approval.decided');
  });

  it('does not decide or disclose an approval if its run becomes foreign before mutation', async () => {
    const plane = new InMemoryControlPlane();
    await plane.startRun({ runId: 'moving', actor: 'fixture', kind: 'build', productId: 'owned', stages: [] });
    plane.approvalRecords.set('moving-approval', approval('moving-approval', 'moving'));
    const deps = plane.deps();
    const decide = deps.approvals.decide.bind(deps.approvals);
    deps.approvals.decide = (id, input, audit, projectIds) => {
      const run = plane.runRecords.get('moving');
      if (run === undefined) throw new Error('fixture run missing');
      plane.runRecords.set('moving', { ...run, productId: 'foreign' });
      return decide(id, input, audit, projectIds);
    };
    const app = createApp(deps, {
      token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    const response = await app.request('/api/approvals/moving-approval/decision', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{"outcome":"approved"}',
    });
    expect(response.status).toBe(404);
    expect(plane.getApproval('moving-approval')?.decidedAt).toBeNull();
    expect(plane.eventRows).toHaveLength(0);
  });

  it('does not cancel a run that becomes foreign after the API read', async () => {
    const plane = new InMemoryControlPlane();
    await plane.startRun({ runId: 'moving', actor: 'fixture', kind: 'build', productId: 'owned', stages: [] });
    const deps = plane.deps();
    const cancel = deps.cancel.requestCancel.bind(deps.cancel);
    deps.cancel.requestCancel = (runId, input, audit, projectIds) => {
      const run = plane.runRecords.get(runId);
      if (run === undefined) throw new Error('fixture run missing');
      plane.runRecords.set(runId, { ...run, productId: 'foreign' });
      return cancel(runId, input, audit, projectIds);
    };
    const app = createApp(deps, {
      token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'], accessScope: 'project',
      corsOrigin: null, streamPollMs: 100,
    });
    const response = await app.request('/api/runs/moving/cancel', { method: 'POST', headers: auth });
    expect(response.status).toBe(404);
    expect(plane.cancelIntents.has('moving')).toBe(false);
    expect(plane.eventRows).toHaveLength(0);
  });

  it('does not disclose run events or approvals after an ownership change before the data read', async () => {
    for (const suffix of ['events', 'approvals'] as const) {
      const plane = new InMemoryControlPlane();
      await plane.startRun({ runId: 'moving', actor: 'fixture', kind: 'build', productId: 'owned', stages: [] });
      await plane.append({ actor: 'fixture', type: 'fixture', payload: { runId: 'moving', secret: 'foreign-fixture-data' } });
      plane.approvalRecords.set('sensitive', approval('sensitive', 'moving'));
      const deps = plane.deps();
      const move = (): void => {
        const run = plane.runRecords.get('moving');
        if (run === undefined) throw new Error('fixture run missing');
        plane.runRecords.set('moving', { ...run, productId: 'foreign' });
      };
      if (suffix === 'events') {
        const read = deps.events.readByRunScoped.bind(deps.events);
        deps.events.readByRunScoped = (id, projectIds, limit) => { move(); return read(id, projectIds, limit); };
      } else {
        const read = deps.approvals.listByRunScoped.bind(deps.approvals);
        deps.approvals.listByRunScoped = (id, projectIds) => { move(); return read(id, projectIds); };
      }
      const app = createApp(deps, { token, operator: 'scoped', operatorRoles: [], projectIds: ['owned'],
        accessScope: 'project', corsOrigin: null, streamPollMs: 100 });
      const response = await app.request(`/api/runs/moving/${suffix}`, { headers: auth });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ [suffix]: [] });
    }
  });
});
