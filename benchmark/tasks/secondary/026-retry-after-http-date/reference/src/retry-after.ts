// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
/** The longest wait the client will ever honour, in milliseconds. */
export const MAX_RETRY_DELAY_MS = 3_600_000;

const IMF_FIXDATE =
  /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * The wait a `Retry-After` header asks for, in milliseconds, or `null` when it asks for nothing usable.
 * `now` is the current time in epoch milliseconds.
 */
export function retryAfterMs(header: string | null, now: number): number | null {
  const value = header?.trim() ?? '';
  if (value === '') {
    return null;
  }
  let wait: number;
  if (/^\d+$/.test(value)) {
    wait = Number(value) * 1000;
  } else if (IMF_FIXDATE.test(value)) {
    const at = Date.parse(value);
    if (!Number.isFinite(at)) {
      return null;
    }
    wait = Math.max(0, at - now);
  } else {
    return null;
  }
  return Math.min(wait, MAX_RETRY_DELAY_MS);
}
