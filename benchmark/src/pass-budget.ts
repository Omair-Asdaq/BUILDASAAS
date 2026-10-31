import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * A **pass**: the live runs an owner makes back to back across configurations and repeats. `LiveBudget`
 * estimates a limit for each route **per run**, so N runs can spend much more than one route's cap.
 * The pass preflight compares estimated limits to a ledger before the first call. The ledger can be
 * incomplete after crashes, unknown usage or concurrent updates, so it is not a billing guarantee.
 *
 * The worst case is `tasks × configs × repeats × routes-per-run × per-route cap`, the formula a reader can
 * check by hand. A run whose review is independent has **two** independently-capped routes (coder +
 * reviewer), so charging the cap once per run would understate its worst case by up to 2×; `routesPerRun`
 * is the number of capped routes a run of *this* configuration uses (1 for A/B, 2 for C). The route
 * cap uses estimates and is not a guarantee of the provider's bill. Crashes and concurrent runs can
 * also leave this ledger incomplete; this preflight is not a hard spending limit.
 */
export interface PassLedger {
  /** USD this pass has already been *measured* to spend, summed over the runs recorded so far. */
  spentUsd: number;
  /** Runs recorded so far. Reported, never used to bound anything on its own. */
  runs: number;
  /** At least one recorded attempt has unknown provider usage; `spentUsd` is only a subtotal. */
  unknownUsage?: boolean;
}

const EMPTY_PASS: PassLedger = { spentUsd: 0, runs: 0 };

/**
 * The pass ledger's file name under `benchmark/.out/`. Housekeeping removes run output but **keeps** this
 * file: it is what makes one ceiling hold across invocations, so deleting it with the run output would
 * silently reset the pass.
 */
export const PASS_LEDGER_FILE = 'live-pass.json';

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
    throw new Error(`invalid or unreadable pass ledger at ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    throw new Error(`invalid pass ledger at ${path}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`invalid pass ledger at ${path}`);
  }
  const record = parsed as { spentUsd?: unknown; runs?: unknown; unknownUsage?: unknown };
  if (typeof record.spentUsd !== 'number' || !Number.isFinite(record.spentUsd) || record.spentUsd < 0 ||
      typeof record.runs !== 'number' || !Number.isSafeInteger(record.runs) || record.runs < 0 ||
      (record.unknownUsage !== undefined && typeof record.unknownUsage !== 'boolean')) {
    throw new Error(`invalid pass ledger at ${path}`);
  }
  return { spentUsd: record.spentUsd, runs: record.runs,
    ...(record.unknownUsage === undefined ? {} : { unknownUsage: record.unknownUsage }) };
}

/** Refuse to start another pass when an earlier recorded attempt has an unknown charge. */
export function assertKnownPassUsage(ledger: PassLedger): void {
  if (ledger.unknownUsage === true || (ledger.runs > 0 && ledger.unknownUsage === undefined)) {
    throw new Error('live pass ledger contains unknown provider usage; reconcile before further live calls');
  }
}

export function writePassLedger(path: string, ledger: PassLedger): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
}

/**
 * Adds one run's measured spend to the ledger **as it stands now**, re-read rather than remembered. A
 * live run records each run as it lands, so a pass that is killed keeps every earlier run's spend, and
 * an intervening completed update is retained. Concurrent read-modify-write operations are not atomic;
 * do not run live passes concurrently.
 */
export function addToPassLedger(path: string, spentUsd: number, runs: number, unknownUsage = false): PassLedger {
  const current = readPassLedger(path);
  const next = { spentUsd: current.spentUsd + spentUsd, runs: current.runs + runs,
    unknownUsage: current.unknownUsage === true || unknownUsage || (current.runs > 0 && current.unknownUsage === undefined) };
  writePassLedger(path, next);
  return next;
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
