import type { Alert } from '@buildasaas/observability';
import type { EventSink } from '@buildasaas/runtime';
import type { BreakerTrip } from '@buildasaas/workflow';

/**
 * Delivery to a channel a human watches (R26, R39/R40). Approvals and alerts were durable — rows the
 * console lists, events on the log — but nothing told anyone they were there, so an approval waited out
 * its timeout in an inbox nobody had open. With `NOTIFY_WEBHOOK_URL` set, each `approval.raised` and
 * `alert.raised` is also posted to a Slack-compatible incoming webhook (`{"text": …}`).
 *
 * - **After the record, never instead of it.** A message is sent once the event is appended, so it never
 *   announces something the log does not hold; the record stays the source of truth.
 * - **Best effort, bounded.** A webhook that is down, slow or refusing costs at most the timeout and a
 *   line on stderr. It never fails the stage, the approval or the alert it describes.
 * - **Says little.** The run, the gate or rule, what approving does, and a link. Never the evidence or a
 *   payload body: those can hold code, test output or a quoted page, and a chat channel is not where
 *   they belong. The URL is never logged, because an incoming webhook's URL is its credential.
 */
export interface NotifyConfig {
  webhookUrl: string;
  /** The console's base URL, so a message links to the run or the inbox. */
  consoleUrl?: string;
  timeoutMs: number;
}

export const DEFAULT_NOTIFY_TIMEOUT_MS = 5_000;

/** How much of one operation or alert message a notification carries. */
const NOTIFY_TEXT_MAX_CHARS = 300;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function loadNotifyConfig(env: NodeJS.ProcessEnv): NotifyConfig | undefined {
  const raw = (env.NOTIFY_WEBHOOK_URL ?? '').trim();
  if (raw === '') {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // The value is not echoed: a webhook URL carries its own secret.
    throw new Error('NOTIFY_WEBHOOK_URL is not a valid URL');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new Error('NOTIFY_WEBHOOK_URL must use https (plain http only for a loopback host)');
  }
  const consoleRaw = (env.NOTIFY_CONSOLE_URL ?? '').trim().replace(/\/+$/, '');
  if (consoleRaw !== '') {
    let consoleUrl: URL;
    try {
      consoleUrl = new URL(consoleRaw);
    } catch {
      throw new Error(`NOTIFY_CONSOLE_URL is not a valid URL (got '${consoleRaw}')`);
    }
    if (consoleUrl.protocol !== 'https:' && consoleUrl.protocol !== 'http:') {
      throw new Error(`NOTIFY_CONSOLE_URL must be an http(s) URL (got '${consoleRaw}')`);
    }
  }
  const timeoutRaw = (env.NOTIFY_TIMEOUT_MS ?? '').trim();
  const timeoutMs = timeoutRaw === '' ? DEFAULT_NOTIFY_TIMEOUT_MS : Number(timeoutRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100) {
    throw new Error(`NOTIFY_TIMEOUT_MS must be an integer >= 100 (got '${timeoutRaw}')`);
  }
  return {
    webhookUrl: url.toString(),
    ...(consoleRaw === '' ? {} : { consoleUrl: consoleRaw }),
    timeoutMs,
  };
}

const clip = (text: string): string =>
  text.length <= NOTIFY_TEXT_MAX_CHARS ? text : `${text.slice(0, NOTIFY_TEXT_MAX_CHARS - 1)}…`;

const stringOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** The message for an event worth a human's attention, or `undefined` for any other event. */
export function notificationText(
  type: string,
  payload: unknown,
  consoleUrl?: string,
): string | undefined {
  const fields = (payload ?? {}) as Record<string, unknown>;
  const runId = stringOf(fields.runId);
  const link = (path: string): string => (consoleUrl === undefined ? '' : ` ${consoleUrl}${path}`);
  if (type === 'approval.raised') {
    const operations = Array.isArray(fields.operations)
      ? fields.operations.filter((entry): entry is string => typeof entry === 'string').map(clip)
      : [];
    const gate = stringOf(fields.gateKey) ?? 'a gate';
    return (
      `Approval needed (${gate})${runId === undefined ? '' : ` for run ${runId}`}: ` +
      `${operations.length === 0 ? 'see the inbox' : operations.join('; ')}.${link('/approvals')}`
    );
  }
  if (type === 'alert.raised') {
    const severity = stringOf(fields.severity) ?? 'warning';
    const rule = stringOf(fields.rule) ?? 'an alert rule';
    const message = clip(stringOf(fields.message) ?? 'no message');
    return (
      `Alert [${severity}] ${rule}${runId === undefined ? '' : ` in run ${runId}`}: ${message}` +
      link(runId === undefined ? '/alerts' : `/runs/${encodeURIComponent(runId)}`)
    );
  }
  return undefined;
}

export type Fetch = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;

export class WebhookNotifier {
  constructor(
    private readonly config: NotifyConfig,
    private readonly fetchImpl: Fetch = (url, init) => fetch(url, init),
  ) {}

  /** Posts the event's message, if it has one. Never throws. */
  async notify(type: string, payload: unknown): Promise<void> {
    const text = notificationText(type, payload, this.config.consoleUrl);
    if (text === undefined) {
      return;
    }
    try {
      const response = await this.fetchImpl(this.config.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
        // A redirect would send the message somewhere the operator did not configure.
        redirect: 'error',
      });
      if (!response.ok) {
        console.error(`notify: the webhook answered ${String(response.status)} to ${type}`);
      }
    } catch (error) {
      console.error(
        `notify: could not deliver ${type} (${error instanceof Error ? error.name : 'unknown error'})`,
      );
    }
  }
}

/** An event sink that notifies after each append it records; the append's own answer is returned. */
export function notifyingSink(sink: EventSink, notifier: Pick<WebhookNotifier, 'notify'>): EventSink {
  return {
    append: async (input) => {
      const appended = await sink.append(input);
      await notifier.notify(input.type, input.payload);
      return appended;
    },
  };
}

/** The alert a tripped worker breaker raises: a job name failing over and over is held, not retried. */
export function breakerTripAlert(trip: BreakerTrip): Alert {
  return {
    rule: 'worker.breaker_tripped',
    severity: 'critical',
    message:
      `job '${trip.jobName}' failed ${String(trip.failures)} times in a row; the worker now holds it ` +
      'and lets one probe through every few minutes until one succeeds',
  };
}
