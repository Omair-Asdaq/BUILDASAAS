import type { Redis } from 'ioredis';

/** What a tripped breaker reports, so the caller can record it and raise one alert. */
export interface BreakerTrip {
  jobName: string;
  failures: number;
  at: string;
}

export interface BreakerOptions {
  /** Separates counters by queue, so a failure run in one queue cannot trip another. */
  namespace?: string;
  /** Consecutive failures of one job name that trip it. */
  threshold?: number;
  /**
   * Called once, when the threshold is first crossed. The caller owns what happens next (a durable
   * event, an alert); the breaker only decides *when*.
   */
  onTrip?: (trip: BreakerTrip) => Promise<void> | void;
}

/** Three consecutive failures, matching the corpus's "retry limits (3 max)" (R1). */
export const DEFAULT_BREAKER_THRESHOLD = 3;

/** Counters expire, so a system that has recovered is not held to an old run of failures. */
const COUNTER_TTL_SECONDS = 24 * 60 * 60;
/**
 * While tripped, one job per this many seconds is let through as a probe (half-open). Its success
 * closes the breaker; without a probe nothing could ever succeed, and a trip would last the full day.
 */
export const PROBE_INTERVAL_SECONDS = 5 * 60;

/**
 * INCR and EXPIRE in one server-side step. Two round-trips could interleave with a crash, leaving a
 * counter with no TTL: the run of failures would never expire and the job name would be broken
 * forever, which is the opposite of what the breaker is for.
 */
const INCR_WITH_TTL = `
local failures = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], ARGV[1])
return failures
`;

/**
 * R3: stops a broken job from being hammered forever. Counts consecutive failures per job name in
 * Redis, so the count survives a restart and is shared by every worker on the queue.
 *
 * The trip is reported **once** per crossing: otherwise every later failure would alert again, which
 * is how an alert channel becomes something people mute. The "reported" marker is a Redis `SET NX`
 * rather than an in-memory boolean, so it is shared by every worker and cannot re-alert after a
 * restart — the counter is shared, so the flag that gates the report must be shared too.
 */
export class ConsecutiveFailureBreaker {
  constructor(
    private readonly redis: Redis,
    private readonly options: BreakerOptions = {},
  ) {
    const threshold = options.threshold ?? DEFAULT_BREAKER_THRESHOLD;
    if (!Number.isInteger(threshold) || threshold < 1) {
      throw new Error(`breaker: threshold must be a positive integer (got ${threshold})`);
    }
  }

  get threshold(): number {
    return this.options.threshold ?? DEFAULT_BREAKER_THRESHOLD;
  }

  private key(jobName: string): string {
    const namespace = this.options.namespace ?? 'default';
    return `buildasaas:breaker:${namespace}:${jobName}:consecutive`;
  }

  /** The shared marker that says this job name is currently refused (R3). */
  private probeKey(jobName: string): string {
    const namespace = this.options.namespace ?? 'default';
    return `buildasaas:breaker:${namespace}:${jobName}:probe`;
  }

  /**
   * Claims the half-open probe slot for this job name. True for at most one caller per
   * {@link PROBE_INTERVAL_SECONDS}, shared across workers through Redis.
   */
  async claimProbe(jobName: string): Promise<boolean> {
    const claimed = await this.redis.set(
      this.probeKey(jobName),
      '1',
      'EX',
      PROBE_INTERVAL_SECONDS,
      'NX',
    );
    return claimed !== null;
  }

  private trippedKey(jobName: string): string {
    const namespace = this.options.namespace ?? 'default';
    return `buildasaas:breaker:${namespace}:${jobName}:tripped`;
  }

  /**
   * True while this job name is short-circuited. The marker expires with the breaker window, so the
   * name resumes on its own once the failures age out. Scoped per name so one bad job cannot stop
   * unrelated jobs on the queue.
   */
  async tripped(jobName: string): Promise<boolean> {
    return (await this.redis.exists(this.trippedKey(jobName))) === 1;
  }

  /** A success breaks the run of failures: the system is working, so forget them. */
  async succeeded(jobName: string): Promise<void> {
    await this.redis.del(this.key(jobName));
    await this.redis.del(this.trippedKey(jobName));
    await this.redis.del(this.probeKey(jobName));
  }

  /** Records a failure and returns the trip when this one crossed the threshold, else null. */
  async failed(jobName: string): Promise<BreakerTrip | null> {
    const key = this.key(jobName);
    const failures = Number(
      await this.redis.eval(INCR_WITH_TTL, 1, key, String(COUNTER_TTL_SECONDS)),
    );

    if (failures < this.threshold) {
      return null;
    }

    // Only the first crosser reports. `SET NX` is atomic and shared, so a second worker (or a
    // restarted one) that also crossed does not raise a duplicate alert.
    const claimed = await this.redis.set(
      this.trippedKey(jobName),
      '1',
      'EX',
      COUNTER_TTL_SECONDS,
      'NX',
    );
    if (claimed === null) {
      return null;
    }

    const trip: BreakerTrip = { jobName, failures, at: new Date().toISOString() };
    await this.options.onTrip?.(trip);
    return trip;
  }
}
