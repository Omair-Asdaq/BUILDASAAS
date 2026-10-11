import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * A **pass**: the live runs an owner makes back to back across configurations and repeats. `LiveBudget`
 * bounds each route **per run**, so N runs can spend N × the cap and no single run's ceiling bounds the
 * experiment. This is the ceiling over the whole pass, and — the important part — it is enforced
 * *before* the first call, from a ledger that survives between invocations.
 *
 * The worst case is `tasks × configs × repeats × per-route cap`, the formula a reader can check by hand.
 * It counts the per-route cap once per run and is deliberately coarse: a run whose review is independent
 * has two capped routes, so its own bound is up to twice the per-route cap. The per-route cap remains the
 * hard bound on any single run; this is the bound on the pass.
 */
export interface PassLedger {
  /** USD this pass has already been *measured* to spend, summed over the runs recorded so far. */
  spentUsd: number;
  /** Runs recorded so far. Reported, never used to bound anything on its own. */
  runs: number;
}

const EMPTY_PASS: PassLedger = { spentUsd: 0, runs: 0 };

/**
 * The pass ledger's file name under `benchmark/.out/`. Housekeeping removes run output but **keeps** this
 * file: it is what makes one ceiling hold across invocations, so deleting it with the run output would
 * silently reset the pass.
 */
export const PASS_LEDGER_FILE = 'live-pass.json';

/**
 * The pass ledger, or an empty pass when there is none. A ledger that cannot be read is **not** a licence
 * to spend: it reads as an empty pass, and the ceiling still applies to this run's own worst case.
 */
export function readPassLedger(path: string): PassLedger {
  if (!existsSync(path)) {
    return { ...EMPTY_PASS };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { ...EMPTY_PASS };
  }
  if (parsed === null || typeof parsed !== 'object') {
    return { ...EMPTY_PASS };
  }
  const record = parsed as { spentUsd?: unknown; runs?: unknown };
  const spentUsd =
    typeof record.spentUsd === 'number' && Number.isFinite(record.spentUsd) && record.spentUsd >= 0
      ? record.spentUsd
      : 0;
  const runs =
    typeof record.runs === 'number' && Number.isInteger(record.runs) && record.runs >= 0 ? record.runs : 0;
  return { spentUsd, runs };
}

export function writePassLedger(path: string, ledger: PassLedger): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
}

export interface PassPreflightInput {
  /** Tasks the pass will run. */
  tasks: number;
  /** Configurations the pass will run. */
  configs: number;
  /** Repeats each task/configuration pair gets. */
  repeats: number;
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
  const worstCaseUsd = input.tasks * input.configs * input.repeats * input.perRouteCapUsd;
  const projectedUsd = input.spentUsd + worstCaseUsd;
  const allowed = projectedUsd <= input.ceilingUsd;
  const line =
    `live pass preflight: ${String(input.tasks)} task(s) × ${String(input.configs)} config(s) × ` +
    `${String(input.repeats)} repeat(s) × $${input.perRouteCapUsd.toFixed(6)} cap = ` +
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
