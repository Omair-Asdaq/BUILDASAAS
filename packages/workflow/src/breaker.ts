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
 * R3: stops a broken job from being hammered forever. Counts consecutive failures per job name in
 * Redis, so the count survives a restart and is shared by every worker on the queue.
 *
 * The trip is reported **once** per crossing: otherwise every later failure would alert again, which
 * is how an alert channel becomes something people mute.
 */
export class ConsecutiveFailureBreaker {
  private tripped = false;

  constructor(
    private readonly redis: Redis,
    private readonly options: BreakerOptions = {},
  ) {}

  get threshold(): number {
    return this.options.threshold ?? DEFAULT_BREAKER_THRESHOLD;
  }

  private key(jobName: string): string {
    const namespace = this.options.namespace ?? 'default';
    return `buildasaas:breaker:${namespace}:${jobName}:consecutive`;
  }

  /** A success breaks the run of failures: the system is working, so forget them. */
  async succeeded(jobName: string): Promise<void> {
    this.tripped = false;
    await this.redis.del(this.key(jobName));
  }

  /** Records a failure and returns the trip when this one crossed the threshold, else null. */
  async failed(jobName: string): Promise<BreakerTrip | null> {
    const key = this.key(jobName);
    const failures = await this.redis.incr(key);
    await this.redis.expire(key, COUNTER_TTL_SECONDS);

    if (failures < this.threshold || this.tripped) {
      return null;
    }
    this.tripped = true;

    const trip: BreakerTrip = { jobName, failures, at: new Date().toISOString() };
    await this.options.onTrip?.(trip);
    return trip;
  }
}
