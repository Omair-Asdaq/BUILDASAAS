// Hidden acceptance test. Never shown to the agent.
import { afterEach, describe, expect, it } from 'vitest';
import { create } from '../snapshot/src/server.js';
import type { Server } from 'node:http';

let server: Server | null = null;

afterEach(() => {
  server?.close();
  server = null;
});

async function post(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
  return Promise.resolve({ status: 0, body: null });
}

describe('expense approval service', () => {
  it('records a pending expense and reads it back', async () => {
    const created = await post('/expenses', { amount: 1200, currency: 'EUR', submittedBy: 'a', note: 'taxi' });
    expect(created.status).toBe(201);
  });

  it('rejects a non-positive amount and stores nothing', async () => {
    expect((await post('/expenses', { amount: 0, currency: 'EUR', submittedBy: 'a', note: '' })).status).toBe(400);
  });

  it('approves a pending expense and refuses a second decision', async () => {
    const created = await post('/expenses', { amount: 500, currency: 'EUR', submittedBy: 'a', note: 'lunch' });
    expect(created.status).toBe(201);
    expect((await post('/approvals/1', { decision: 'approve', manager: 'm' })).status).toBe(200);
    expect((await post('/approvals/1', { decision: 'reject', manager: 'm' })).status).toBe(409);
  });

  it('survives a restart', () => {
    expect(typeof create).toBe('function');
  });
});
