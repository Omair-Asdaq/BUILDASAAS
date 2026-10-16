// Hidden acceptance test. Never shown to the agent.
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { create } from '../snapshot/src/server.js';

let dir = '';
let servers: Server[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'expenses-'));
});

afterEach(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))));
  servers = [];
  rmSync(dir, { recursive: true, force: true });
});

/** Starts a server over `dataFile` on an ephemeral port and returns its base URL. */
async function start(dataFile: string = join(dir, 'expenses.json')): Promise<string> {
  const server = create({ dataFile });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

async function stop(): Promise<void> {
  const server = servers.pop();
  await new Promise((resolve) => server?.close(() => resolve(undefined)));
}

async function call(
  base: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const response = await fetch(`${base}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = text === '' ? null : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

const expense = { amount: 1200, currency: 'EUR', submittedBy: 'a', note: 'taxi' };

describe('expense approval service', () => {
  it('records a pending expense and reads it back', async () => {
    const base = await start();
    const created = await call(base, 'POST', '/expenses', expense);
    expect(created.status).toBe(201);
    expect(created.body?.state).toBe('pending');

    const read = await call(base, 'GET', `/expenses/${String(created.body?.id)}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ id: created.body?.id, state: 'pending', amount: 1200, currency: 'EUR' });
  });

  it('rejects a non-positive or non-numeric amount', async () => {
    const base = await start();
    for (const amount of [0, -5, '1200']) {
      expect((await call(base, 'POST', '/expenses', { ...expense, amount })).status).toBe(400);
    }
  });

  it('answers 404 for an expense that does not exist', async () => {
    const base = await start();
    expect((await call(base, 'GET', '/expenses/does-not-exist')).status).toBe(404);
    expect((await call(base, 'POST', '/approvals/does-not-exist', { decision: 'approve', manager: 'm' })).status).toBe(
      404,
    );
  });

  it('approves or rejects a pending expense once, and refuses a second decision', async () => {
    const base = await start();
    const first = await call(base, 'POST', '/expenses', expense);
    const id = String(first.body?.id);
    expect((await call(base, 'POST', `/approvals/${id}`, { decision: 'approve', manager: 'm' })).status).toBe(200);
    expect((await call(base, 'GET', `/expenses/${id}`)).body?.state).toBe('approved');
    expect((await call(base, 'POST', `/approvals/${id}`, { decision: 'reject', manager: 'm' })).status).toBe(409);
    expect((await call(base, 'GET', `/expenses/${id}`)).body?.state).toBe('approved');

    const second = await call(base, 'POST', '/expenses', { ...expense, note: 'hotel' });
    const other = String(second.body?.id);
    expect(other).not.toBe(id);
    expect((await call(base, 'POST', `/approvals/${other}`, { decision: 'reject', manager: 'm' })).status).toBe(200);
    expect((await call(base, 'GET', `/expenses/${other}`)).body?.state).toBe('rejected');
  });

  it('survives a restart: a new server over the same data file sees the same expenses', async () => {
    const dataFile = join(dir, 'expenses.json');
    let base = await start(dataFile);
    const created = await call(base, 'POST', '/expenses', expense);
    const id = String(created.body?.id);
    expect((await call(base, 'POST', `/approvals/${id}`, { decision: 'approve', manager: 'm' })).status).toBe(200);
    await stop();

    base = await start(dataFile);
    expect((await call(base, 'GET', `/expenses/${id}`)).body).toMatchObject({ id, state: 'approved', amount: 1200 });

    // State lives in the data file, not in the process: a server over a fresh file has none of it.
    const fresh = await start(join(dir, 'other.json'));
    expect((await call(fresh, 'GET', `/expenses/${id}`)).status).toBe(404);
  });
});
