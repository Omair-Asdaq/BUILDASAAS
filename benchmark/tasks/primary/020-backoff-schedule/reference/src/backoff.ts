// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface BackoffOptions {
  attempts: number;
  baseMs: number;
  maxMs: number;
  random: () => number;
}

export function backoffSchedule(options: BackoffOptions): number[] {
  if (!Number.isInteger(options.attempts) || options.attempts < 1) {
    throw new RangeError('attempts must be an integer of at least 1');
  }
  if (!Number.isInteger(options.baseMs) || options.baseMs < 1) {
    throw new RangeError('baseMs must be an integer of at least 1');
  }
  if (!Number.isInteger(options.maxMs) || options.maxMs < options.baseMs) {
    throw new RangeError('maxMs must be an integer of at least baseMs');
  }
  const delays: number[] = [];
  for (let attempt = 0; attempt < options.attempts; attempt += 1) {
    const ceiling = Math.min(options.maxMs, options.baseMs * 2 ** attempt);
    delays.push(Math.floor(options.random() * (ceiling + 1)));
  }
  return delays;
}
