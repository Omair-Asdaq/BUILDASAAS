import { afterEach, describe, expect, it, vi } from 'vitest';

import { HttpClient } from './client';

afterEach(() => vi.unstubAllGlobals());

describe('cancellation client', () => {
  it('sends the authenticated request and validates the response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      runId: 'run/a', status: 'cancel_requested', cancelRequestedAt: '2026-11-03T00:00:00.000Z',
    }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await new HttpClient('fixture-token').cancelRun('run/a', { reason: 'stop' });
    expect(result.status).toBe('cancel_requested');
    expect(fetchMock).toHaveBeenCalledWith('/api/runs/run%2Fa/cancel', {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'stop' }),
    });
  });

  it('surfaces API refusal instead of reporting a request as accepted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'run already terminal' }), { status: 409 })));
    await expect(new HttpClient('fixture-token').cancelRun('run-a', {})).rejects.toMatchObject({
      status: 409, message: 'run already terminal',
    });
  });
});
