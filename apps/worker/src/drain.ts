/**
 * The build epoch of the token-aware effect ledger (`0019_effect_claim_owner`).
 *
 * Anything older than this build does not filter `stage_effect.owner_token` on `complete`/`release`,
 * so an old worker can finish a claim a newer worker owns. Two generations must therefore not consume
 * the same queue at the same time.
 */
export const EFFECT_CLAIM_EPOCH = '0019_effect_claim_owner';

/** `boundary`: check once, while the recorded epoch differs. `always`: check every boot. */
export type DrainMode = 'boundary' | 'always';

export interface DrainProbe {
  countActive(): Promise<number>;
  countWorkers(): Promise<number>;
}

/** The slice of `PostgresEpochStore` the check needs, so it can be driven by a fake in tests. */
export interface EpochStore {
  current(): Promise<string | null>;
  adopt(epoch: string): Promise<{ previous: string | null; changed: boolean }>;
}

export interface DrainOptions {
  mode: DrainMode;
  probe: DrainProbe;
  epochs: EpochStore;
  queueName: string;
  /** The epoch this build claims. Defaults to {@link EFFECT_CLAIM_EPOCH}. */
  epoch?: string;
}

export interface DrainResult {
  /** False when this boot is not crossing the boundary, so nothing was probed. */
  checked: boolean;
  previousEpoch: string | null;
}

/** `WORKER_DRAIN_CHECK=always` opts into checking every boot; the default is boundary-only. */
export function loadDrainMode(env: NodeJS.ProcessEnv = process.env): DrainMode {
  const raw = (env.WORKER_DRAIN_CHECK ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'boundary') {
    return 'boundary';
  }
  if (raw === 'always') {
    return 'always';
  }
  throw new Error(`WORKER_DRAIN_CHECK must be 'boundary' or 'always' (got '${raw}')`);
}

/**
 * Refuses to start consuming while another consumer may still be running.
 *
 * Both signals matter: a connected worker can pick up a job at any moment, and an `active` job is one
 * somebody is executing (or one a dead worker still holds until its lock expires). Age and queue state
 * alone cannot prove a worker is gone, so this errs towards refusing: an operator who has drained the
 * old generation sees it pass, and a supervisor retries a refused boot.
 */
export async function assertQueueDrained(probe: DrainProbe, queueName: string): Promise<void> {
  const [workers, active] = await Promise.all([probe.countWorkers(), probe.countActive()]);
  if (workers > 0 || active > 0) {
    throw new Error(
      `worker: queue '${queueName}' is not drained (${String(workers)} live worker connection(s), ` +
        `${String(active)} active job(s)). Effect claims written by this build are only safe against ` +
        'other token-aware workers: stop the previous generation, let its jobs finish, then start this ' +
        'build.',
    );
  }
}

/**
 * Enforces the drain check at the generation boundary and records the epoch once it passes.
 *
 * Checking on every boot would make a second replica impossible, so the epoch in Postgres is the
 * gate: the check runs while the stored epoch differs from this build's, and after it passes this
 * build records its own epoch.
 */
export async function enforceDrain(options: DrainOptions): Promise<DrainResult> {
  const epoch = options.epoch ?? EFFECT_CLAIM_EPOCH;
  const previousEpoch = await options.epochs.current();
  if (options.mode === 'boundary' && previousEpoch === epoch) {
    return { checked: false, previousEpoch };
  }
  await assertQueueDrained(options.probe, options.queueName);
  await options.epochs.adopt(epoch);
  return { checked: true, previousEpoch };
}
