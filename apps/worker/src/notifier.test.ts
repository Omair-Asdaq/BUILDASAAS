import { describe, expect, it, vi } from 'vitest';

import {
  WebhookNotifier,
  breakerTripAlert,
  loadNotifyConfig,
  notificationText,
  notifyingSink,
} from './notifier.js';
import type { Fetch, NotifyConfig } from './notifier.js';

const HOOK = 'https://hooks.example.com/services/T000/B000/secret-part';
const CONFIG: NotifyConfig = { webhookUrl: HOOK, consoleUrl: 'https://console.example.com', timeoutMs: 500 };

function recordingFetch(answer: { ok: boolean; status: number } | Error = { ok: true, status: 200 }) {
  const posts: { url: string; body: unknown; redirect: RequestInit['redirect'] }[] = [];
  const fetchImpl: Fetch = (url, init) => {
    // The notifier always sends a JSON string body.
    posts.push({ url, body: JSON.parse(init.body as string) as unknown, redirect: init.redirect });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { posts, fetchImpl };
}

describe('notifications a human watches', () => {
  it('says what approving does and links the inbox, without the evidence', () => {
    const text = notificationText(
      'approval.raised',
      {
        runId: 'run-1',
        gateKey: 'policy',
        operations: ['run run-1: write on workspace (stage code)'],
        evidence: ['const secretLookingCode = 1;'],
      },
      'https://console.example.com',
    );
    expect(text).toBe(
      'Approval needed (policy) for run run-1: run run-1: write on workspace (stage code). https://console.example.com/approvals',
    );
    expect(text).not.toContain('secretLookingCode');
  });

  it('names an alert by severity, rule and run, links the run, and clips a long message', () => {
    const text = notificationText(
      'alert.raised',
      { rule: 'span.error', severity: 'critical', message: 'x'.repeat(1000), runId: 'run 2' },
      'https://console.example.com',
    );
    expect(text?.startsWith('Alert [critical] span.error in run run 2: xxx')).toBe(true);
    expect(text?.endsWith('… https://console.example.com/runs/run%202')).toBe(true);
    expect(notificationText('alert.raised', { rule: 'r', severity: 'warning', message: 'm' })).toBe(
      'Alert [warning] r: m',
    );
    expect(notificationText('stage.succeeded', { runId: 'run-1' })).toBeUndefined();
  });

  it('posts after the event is recorded, and returns the record’s own answer', async () => {
    const order: string[] = [];
    const { posts, fetchImpl } = recordingFetch();
    const notifier = new WebhookNotifier(CONFIG, (url, init) => {
      order.push('notified');
      return fetchImpl(url, init);
    });
    const sink = notifyingSink(
      {
        append: () => {
          order.push('recorded');
          return Promise.resolve({ seq: 7, hash: 'h' });
        },
      },
      notifier,
    );
    const appended = await sink.append({
      actor: 'system',
      type: 'alert.raised',
      payload: { rule: 'span.error', severity: 'warning', message: 'stage failed', runId: 'run-3' },
    });
    await sink.append({ actor: 'system', type: 'stage.succeeded', payload: { runId: 'run-3' } });

    expect(appended).toEqual({ seq: 7, hash: 'h' });
    expect(order).toEqual(['recorded', 'notified', 'recorded']);
    expect(posts).toEqual([
      {
        url: HOOK,
        body: { text: 'Alert [warning] span.error in run run-3: stage failed https://console.example.com/runs/run-3' },
        redirect: 'error',
      },
    ]);
  });

  it('never fails what it describes, and never logs the webhook URL', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const down = new WebhookNotifier(CONFIG, recordingFetch(new TypeError('fetch failed')).fetchImpl);
      await expect(down.notify('alert.raised', { rule: 'r', message: 'm' })).resolves.toBeUndefined();
      const refusing = new WebhookNotifier(CONFIG, recordingFetch({ ok: false, status: 403 }).fetchImpl);
      await refusing.notify('approval.raised', { runId: 'run-4', operations: ['x'] });

      const logged = errors.mock.calls.map((call) => String(call[0]));
      expect(logged).toEqual([
        'notify: could not deliver alert.raised (TypeError)',
        'notify: the webhook answered 403 to approval.raised',
      ]);
      expect(logged.join('\n')).not.toContain('secret-part');
    } finally {
      errors.mockRestore();
    }
  });

  it('is off without a webhook, and refuses one it should not post to', () => {
    expect(loadNotifyConfig({})).toBeUndefined();
    expect(loadNotifyConfig({ NOTIFY_WEBHOOK_URL: HOOK, NOTIFY_CONSOLE_URL: 'https://console.example.com/' })).toEqual({
      webhookUrl: HOOK,
      consoleUrl: 'https://console.example.com',
      timeoutMs: 5000,
    });
    expect(loadNotifyConfig({ NOTIFY_WEBHOOK_URL: 'http://localhost:9000/hook' })?.webhookUrl).toBe(
      'http://localhost:9000/hook',
    );
    expect(() => loadNotifyConfig({ NOTIFY_WEBHOOK_URL: 'http://hooks.example.com/x' })).toThrow(/must use https/);
    // The rejected value is not echoed back: it may be a credential.
    expect(() => loadNotifyConfig({ NOTIFY_WEBHOOK_URL: 'not a url secret-part' })).toThrow(
      /^NOTIFY_WEBHOOK_URL is not a valid URL$/,
    );
    expect(() => loadNotifyConfig({ NOTIFY_WEBHOOK_URL: HOOK, NOTIFY_TIMEOUT_MS: '5' })).toThrow(/NOTIFY_TIMEOUT_MS/);
  });

  it('turns a tripped worker breaker into a critical alert', () => {
    expect(breakerTripAlert({ jobName: 'run', failures: 3, at: '2026-10-19T00:00:00.000Z' })).toEqual({
      rule: 'worker.breaker_tripped',
      severity: 'critical',
      message:
        "job 'run' failed 3 times in a row; the worker now holds it and lets one probe through every few minutes until one succeeds",
    });
  });
});
