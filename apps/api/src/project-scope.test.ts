import { describe, expect, it } from 'vitest';

import { createApp } from './app.js';
import { loadApiConfig } from './config.js';
import { InMemoryControlPlane } from './fakes.js';

const token = 'fixture-token-at-least-24-characters';
const auth = { Authorization: `Bearer ${token}` };

describe('explicit project-scoped API', () => {
  it('requires a nonempty server-configured allowlist and rejects unknown modes', () => {
    expect(() => loadApiConfig({ API_TOKEN: token, API_ACCESS_SCOPE: 'project' })).toThrow(/API_PROJECT_IDS/);
    expect(() => loadApiConfig({ API_TOKEN: token, API_ACCESS_SCOPE: 'unexpected' })).toThrow(/API_ACCESS_SCOPE/);
    expect(loadApiConfig({ API_TOKEN: token, API_ACCESS_SCOPE: 'project', API_PROJECT_IDS: 'owned' }).accessScope).toBe('project');
    expect(() => createApp(new InMemoryControlPlane().deps(), {
      token, operator: 'scoped', operatorRoles: [], projectIds: [''], accessScope: 'project', corsOrigin: null, streamPollMs: 100,
    })).toThrow(/nonempty project allowlist/);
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
    for (const path of ['/api/stream', '/api/approvals', '/api/governance/patterns', '/api/kill-switch',
      '/api/alerts', '/api/recovery/stalled', '/api/model/reservations']) {
      expect((await app.request(path, { headers: auth })).status, path).toBe(403);
    }
    for (const path of ['/api/approvals/id/decision', '/api/alerts/1/ack', '/api/model/reservations/id/settle',
      '/api/runs/owned/resolution', '/api/runs/owned/claim-resolution', '/api/runs/owned/claim-escalation']) {
      expect((await app.request(path, { method: 'POST', headers: auth })).status, path).toBe(403);
    }
    expect((await app.request('/api/kill-switch', { method: 'PUT', headers: auth })).status).toBe(403);
    expect((await app.request('/api/runs/owned/future-control', { headers: auth })).status).toBe(403);
    expect((await app.request('/api/runs')).status).toBe(401);
  });
});
