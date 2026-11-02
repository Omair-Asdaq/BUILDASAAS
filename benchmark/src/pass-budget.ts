import { randomUUID } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

/**
 * A **pass**: the live runs an owner makes back to back across configurations and repeats. `LiveBudget`
 * estimates a limit for each route **per run**, so N runs can spend much more than one route's cap.
 * The pass preflight compares estimated limits to a ledger before the first call.
 *
 * The ledger is written **in two phases**, because every other order can lose spend:
 *   1. `beginPassAttempt` records a durable intent — a unique id and the route — **before** a live path
 *      may call a model;
 *   2. `finalizePassAttempt` closes it with the usage that was measured, or as unknown when usage is
 *      missing. A process killed between the two leaves the intent, and every later live preflight
 *      refuses while an intent is open (FA-034).
 *
 * It is still not a billing guarantee. The worst case is
 * `tasks × configs × repeats × routes-per-run × per-route cap`, the formula a reader can check by hand.
 * A run whose review is independent has **two** independently-capped routes (coder + reviewer), so
 * charging the cap once per run would understate its worst case by up to 2×; `routesPerRun` is the
 * number of capped routes a run of *this* configuration uses (1 for A/B, 2 for C). The route cap uses
 * estimates, and a missing ledger file is still indistinguishable from a new pass.
 */
export interface PassLedger {
  /** USD this pass has already been *measured* to spend, summed over the runs recorded so far. */
  spentUsd: number;
  /** Runs recorded so far. Reported, never used to bound anything on its own. */
  runs: number;
  /** At least one recorded attempt has unknown provider usage; `spentUsd` is only a subtotal. */
  unknownUsage?: boolean;
  /**
   * Attempts whose intent is recorded and whose outcome is not: a live path still running, or one that
   * was killed. Any entry here refuses the next live preflight, so spending cannot continue past a
   * crash on the assumption that the subtotal is complete.
   */
  openAttempts?: PassAttempt[];
}

/** One live attempt's durable intent: written before the call, removed when its outcome is recorded. */
export interface PassAttempt {
  /** Unique per attempt; `finalizePassAttempt` closes exactly this one. */
  id: string;
  /** Which live call this was — the command, configuration and task — so a leftover is readable. */
  route: string;
  /** When the intent was written, ISO-8601. */
  startedAt: string;
}

const EMPTY_PASS: PassLedger = { spentUsd: 0, runs: 0 };

/**
 * The pass ledger's file name under `benchmark/.out/`. Housekeeping removes run output but **keeps** this
 * file: it is what makes one ceiling hold across invocations, so deleting it with the run output would
 * silently reset the pass.
 */
export const PASS_LEDGER_FILE = 'live-pass.json';

/** The lock file a writer holds while it reads, changes and rewrites the ledger. Beside the ledger. */
export function passLockPath(path: string): string {
  return `${path}.lock`;
}

/** How long a writer waits for the lock before refusing to update the ledger. */
export const PASS_LOCK_WAIT_MS = 3_000;

/**
 * A lock older than this is treated as a crashed writer's and broken. It is a heuristic: a live path
 * that legitimately holds the lock for longer gets its update refused rather than silently interleaved,
 * which is the safe direction.
 */
export const PASS_LOCK_STALE_MS = 60_000;

/** The pause between attempts to take the lock. */
const PASS_LOCK_RETRY_MS = 5;

function invalid(path: string): Error {
  return new Error(`invalid pass ledger at ${path}`);
}

function parseAttempts(value: unknown, path: string): PassAttempt[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw invalid(path);
  }
  return value.map((entry) => {
    const attempt = (entry ?? {}) as { id?: unknown; route?: unknown; startedAt?: unknown };
    if (
      typeof attempt.id !== 'string' || attempt.id.trim() === '' ||
      typeof attempt.route !== 'string' ||
      typeof attempt.startedAt !== 'string'
    ) {
      throw invalid(path);
    }
    return { id: attempt.id, route: attempt.route, startedAt: attempt.startedAt };
  });
}

/**
 * The pass ledger, or an empty pass when there is none. An unreadable or malformed existing ledger
 * must stop the run: replacing unknown previous spend with zero would permit additional spending.
 */
export function readPassLedger(path: string): PassLedger {
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...EMPTY_PASS };
    throw invalid(path);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw invalid(path);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalid(path);
  }
  const record = parsed as { spentUsd?: unknown; runs?: unknown; unknownUsage?: unknown; openAttempts?: unknown };
  if (typeof record.spentUsd !== 'number' || !Number.isFinite(record.spentUsd) || record.spentUsd < 0 ||
      typeof record.runs !== 'number' || !Number.isSafeInteger(record.runs) || record.runs < 0 ||
      (record.unknownUsage !== undefined && typeof record.unknownUsage !== 'boolean')) {
    throw invalid(path);
  }
  const open = parseAttempts(record.openAttempts, path);
  return { spentUsd: record.spentUsd, runs: record.runs,
    ...(record.unknownUsage === undefined ? {} : { unknownUsage: record.unknownUsage }),
    ...(open.length === 0 ? {} : { openAttempts: open }) };
}

/** Names the open attempts, bounded, so a refusal says which live call never reported an outcome. */
function describeOpen(attempts: readonly PassAttempt[]): string {
  return attempts
    .slice(0, 3)
    .map((attempt) => `${attempt.route} (${attempt.id}, started ${attempt.startedAt})`)
    .join('; ');
}

/**
 * Refuse another live call when an earlier attempt cannot be accounted for: an explicit unknown-usage
 * marker, a legacy nonempty ledger that never stated completeness, or an intent that was never closed.
 */
export function assertKnownPassUsage(ledger: PassLedger): void {
  if (ledger.unknownUsage === true || (ledger.runs > 0 && ledger.unknownUsage === undefined)) {
    throw new Error('live pass ledger contains unknown provider usage; reconcile before further live calls');
  }
  const open = ledger.openAttempts ?? [];
  if (open.length > 0) {
    throw new Error(
      `live pass ledger holds ${String(open.length)} live attempt(s) with no recorded outcome ` +
        `(${describeOpen(open)}); their spend is unknown — reconcile before further live calls`,
    );
  }
}

/**
 * Write the ledger **atomically**: a temp file beside it, then a rename, so a reader sees the previous
 * ledger or the new one and never a half-written file. A failure leaves the previous content in place
 * and removes the temp file.
 *
 * This is the raw write and takes no lock: the mutators below hold the ledger's lock around
 * read → change → write, and taking it here as well would deadlock them.
 */
export function writePassLedger(path: string, ledger: PassLedger): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${String(process.pid)}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    renameSync(temp, path);
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {
      // The temp file was never created: nothing to remove.
    }
    throw new Error(`could not write the live pass ledger at ${path}`);
  }
}

/** A synchronous pause. `Atomics.wait` blocks this thread only, which is what a lock retry needs. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface PassLockOptions {
  /** Override the wait before refusing. A test uses a short one; a live path uses the default. */
  waitMs?: number;
  /** Override the age at which a lock is treated as abandoned. */
  staleMs?: number;
}

/**
 * Run `update` while holding the ledger's lock file, so two writers — two processes, or two commands
 * started by one owner — cannot lose each other's update. Contention waits; a lock abandoned by a
 * crashed writer is broken after `staleMs`; a lock that does not clear inside `waitMs` is refused
 * rather than written over. Only the update of this file is serialized, and only for writers that go
 * through this function.
 */
export function withPassLedgerLock<T>(path: string, update: () => T, options: PassLockOptions = {}): T {
  const lock = passLockPath(path);
  const waitMs = options.waitMs ?? PASS_LOCK_WAIT_MS;
  const staleMs = options.staleMs ?? PASS_LOCK_STALE_MS;
  mkdirSync(dirname(lock), { recursive: true });
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new Error(`could not lock the live pass ledger at ${path}`);
      }
      const stats = statSync(lock, { throwIfNoEntry: false });
      if (stats !== undefined && Date.now() - stats.mtimeMs > staleMs) {
        try {
          unlinkSync(lock);
        } catch {
          // Another writer broke the same stale lock first: the retry takes its own.
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `the live pass ledger at ${path} is locked by another writer; refusing to update it ` +
            `after ${String(waitMs)} ms`,
        );
      }
      sleepSync(PASS_LOCK_RETRY_MS);
    }
  }
  try {
    return update();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // A stale-lock break by another writer already removed it.
    }
  }
}

function assertEntry(spentUsd: number, runs: number): void {
  if (!Number.isFinite(spentUsd) || spentUsd < 0) {
    throw new Error(`a pass entry must be a finite, non-negative USD amount (got ${String(spentUsd)})`);
  }
  if (!Number.isSafeInteger(runs) || runs < 0) {
    throw new Error(`a pass entry must add a whole number of runs (got ${String(runs)})`);
  }
}

/**
 * The next ledger, from the one that is on disk now. The legacy rule is kept: a nonempty ledger that
 * never stated completeness is treated as incomplete, because its subtotal cannot be proven either.
 */
function mergedPassLedger(
  current: PassLedger,
  spentUsd: number,
  runs: number,
  incomplete: boolean,
  openAttempts: readonly PassAttempt[],
): PassLedger {
  assertEntry(spentUsd, runs);
  return {
    spentUsd: current.spentUsd + spentUsd,
    runs: current.runs + runs,
    unknownUsage: current.unknownUsage === true || incomplete || (current.runs > 0 && current.unknownUsage === undefined),
    ...(openAttempts.length === 0 ? {} : { openAttempts: [...openAttempts] }),
  };
}

/**
 * Adds one run's measured spend to the ledger **as it stands on disk**, re-read under the ledger's
 * lock rather than remembered, so a pass that is killed keeps every earlier run's spend and an
 * intervening completed update is retained.
 */
export function addToPassLedger(path: string, spentUsd: number, runs: number, unknownUsage = false): PassLedger {
  return withPassLedgerLock(path, () => {
    const current = readPassLedger(path);
    const next = mergedPassLedger(current, spentUsd, runs, unknownUsage, current.openAttempts ?? []);
    writePassLedger(path, next);
    return next;
  });
}

export interface PassAttemptIntent {
  /** The live call this intent is for, in words: the command, the configuration and the task. */
  route: string;
  /** Defaults to a fresh UUID; a caller states one only in a test. */
  id?: string;
  /** Defaults to now; a caller states one only in a test. */
  at?: string;
}

/**
 * Record the intent for one live attempt **before** it may call a model. It refuses when another intent
 * is still open — that is a live path whose spend is not recorded yet, and two of them spending against
 * one ceiling at the same time is exactly what the ledger cannot account for.
 */
export function beginPassAttempt(path: string, intent: PassAttemptIntent): PassAttempt {
  const attempt: PassAttempt = {
    id: intent.id ?? randomUUID(),
    route: intent.route,
    startedAt: intent.at ?? new Date().toISOString(),
  };
  return withPassLedgerLock(path, () => {
    const current = readPassLedger(path);
    const open = current.openAttempts ?? [];
    if (open.length > 0) {
      throw new Error(
        `the live pass ledger at ${path} already holds an unfinalized attempt ` +
          `(${describeOpen(open)}); refusing to start another live call`,
      );
    }
    writePassLedger(path, { ...current, openAttempts: [attempt] });
    return attempt;
  });
}

export interface PassAttemptUsage {
  /** USD the attempt was measured to spend. */
  costUsd: number;
  /** Absent means the flow could not report usage, which is recorded as unknown — never as zero. */
  unknownUsage?: boolean | readonly unknown[];
  /** How many runs this attempt counts as. A call that is not a run counts as none. Defaults to 1. */
  runs?: number;
}

/** Missing usage is unknown, never zero: an absent report and an empty list are different facts. */
function usageIncomplete(unknownUsage: boolean | readonly unknown[] | undefined): boolean {
  if (unknownUsage === undefined) {
    return true;
  }
  return typeof unknownUsage === 'boolean' ? unknownUsage : unknownUsage.length > 0;
}

/**
 * Close one recorded intent: its spend is added, its id removed, and its unknown-usage marker set when
 * the usage was missing. The whole read-modify-write happens under the ledger's lock.
 */
export function finalizePassAttempt(path: string, id: string, usage: PassAttemptUsage): PassLedger {
  return withPassLedgerLock(path, () => {
    const current = readPassLedger(path);
    const open = current.openAttempts ?? [];
    const remaining = open.filter((attempt) => attempt.id !== id);
    if (remaining.length === open.length) {
      throw new Error(
        `the live pass ledger at ${path} holds no unfinalized attempt '${id}' to record an outcome for`,
      );
    }
    const next = mergedPassLedger(
      current,
      usage.costUsd,
      usage.runs ?? 1,
      usageIncomplete(usage.unknownUsage),
      remaining,
    );
    writePassLedger(path, next);
    return next;
  });
}

/** Persist a live run before stopping subsequent runs when its provider usage is incomplete. */
export function recordLivePassRun(path: string, usage: { costUsd: number; unknownUsage?: readonly unknown[] }): void {
  const incomplete = usage.unknownUsage === undefined || usage.unknownUsage.length > 0;
  assertKnownPassUsage(addToPassLedger(path, usage.costUsd, 1, incomplete));
}

export interface PassPreflightInput {
  /** Tasks the pass will run. */
  tasks: number;
  /** Configurations the pass will run. */
  configs: number;
  /** Repeats each task/configuration pair gets. */
  repeats: number;
  /**
   * The number of independently-capped routes one run of this configuration uses: 1 for A/B (coder
   * only), 2 for C (coder and its independent reviewer). `runBudget` caps each route separately, so a
   * run's own worst case is `routesPerRun × perRouteCapUsd`.
   */
  routesPerRun: number;
  /** `LIVE_BUDGET_CAP_USD`: the USD ceiling one route gets per run. */
  perRouteCapUsd: number;
  /** `LIVE_PASS_CAP_USD`: the ceiling over the whole pass. */
  ceilingUsd: number;
  /** What the pass has already been measured to spend. */
  spentUsd: number;
}

export interface PassDecision {
  allowed: boolean;
  worstCaseUsd: number;
  /** The `tasks × configs × repeats × cap` line, printed whatever the decision. */
  line: string;
  /** Why the pass is refused, or `null` when it is allowed. */
  reason: string | null;
}

export function passPreflight(input: PassPreflightInput): PassDecision {
  const worstCaseUsd =
    input.tasks * input.configs * input.repeats * input.routesPerRun * input.perRouteCapUsd;
  const projectedUsd = input.spentUsd + worstCaseUsd;
  const allowed = projectedUsd <= input.ceilingUsd;
  const line =
    `live pass preflight: ${String(input.tasks)} task(s) × ${String(input.configs)} config(s) × ` +
    `${String(input.repeats)} repeat(s) × ${String(input.routesPerRun)} capped route(s) × ` +
    `$${input.perRouteCapUsd.toFixed(6)} cap = ` +
    `$${worstCaseUsd.toFixed(6)} worst case; already recorded $${input.spentUsd.toFixed(6)} of ` +
    `$${input.ceilingUsd.toFixed(6)} (LIVE_PASS_CAP_USD)`;
  return {
    allowed,
    worstCaseUsd,
    line,
    reason: allowed
      ? null
      : `the pass would project to $${projectedUsd.toFixed(6)}, over the $${input.ceilingUsd.toFixed(6)} ` +
        'LIVE_PASS_CAP_USD ceiling — a live run is never started this way',
  };
}
