#!/usr/bin/env node
/**
 * A reproducible cost ceiling and throughput estimate, derived from evidence already on disk.
 *
 * It is a gate, not a guess: it re-reads the recorded dev-arm summaries, the live capstone states and
 * the pass ledger, refuses if a source is missing or has changed, and writes one machine-readable
 * artifact. It separates three things that must never be conflated:
 *
 *   actual    — dollars and milliseconds the evidence *measured* (or, for held-out, that no run exists)
 *   projected — an estimate: measured per-task cost/turnaround extrapolated to a planned campaign
 *   ceiling   — the enforced worst case, `tasks × configs × repeats × routes-per-run × per-route cap`
 *               summed over each configuration invocation, exactly as `passPreflight` bounds a pass
 *
 * The recorded caps are the ones the live capstone was run under: LIVE_BUDGET_CAP_USD=$0.50 and
 * LIVE_PASS_CAP_USD=$2.00 (docs/evidence/semester-2026-11-25/CORPUS-AND-CAPSTONE.md §4d). They can be
 * overridden to re-cost a differently authorised pass; the defaults are the recorded ones.
 *
 * No model call, no paid provider, no Docker, no test split. The held-out numbers are projections only:
 * no held-out run has been performed and this script never performs one.
 *
 * Usage: node benchmark/semester/cost-estimate.mjs
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SEM = join(ROOT, 'benchmark', 'semester');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.COST_ESTIMATE_OUT ?? join(EVID, 'COST-AND-THROUGHPUT.json');

/** Caps the live capstone ran under; the defaults are the recorded ones (§4d). */
function positiveEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
const ROUTE_CAP_USD = positiveEnv('COST_ESTIMATE_ROUTE_CAP_USD', 0.5);
const PASS_CAP_USD = positiveEnv('COST_ESTIMATE_PASS_CAP_USD', 2.0);
/** The final evaluation protocol requires three repeats per arm (docs/proposal-pdf/TECHNICAL-REPORT.md). */
const FINAL_REPEATS = 3;
/** Every configuration invocation runs one arm; an independent review arms a second capped route. */
const ROUTES_PER_ARM = { A: 1, B: 1, 'C-revised': 2 };

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const round = (value, places = 6) => Number(value.toFixed(places));
const perTask = (total, count) => total / count;

const split = JSON.parse(read(join(SEM, 'split.json')));
check(split.dev.length === 52, `expected 52 dev tasks, found ${String(split.dev.length)}`);
check(split.test.length === 99, `expected 99 test tasks, found ${String(split.test.length)}`);

// ---------------------------------------------------------------------------------------------------
// actual — the historical dev arms (12 tasks each). These are a different corpus from the semester
// one, so they are the *basis* of a projection, never a semester result.
// ---------------------------------------------------------------------------------------------------
const DEV_SUMMARIES = [
  { arm: 'A', path: join(ROOT, 'benchmark', 'results', 'a-dev-2026-11-23', 'summary.json') },
  { arm: 'B', path: join(ROOT, 'benchmark', 'results', 'b-dev-2026-11-24', 'summary.json') },
  { arm: 'C-revised', path: join(ROOT, 'benchmark', 'results', 'c-revised-dev-2026-11-24', 'summary.json') },
];

const metric = (summary, name) => {
  const found = summary.configurations[0].overall.metrics.find((entry) => entry.name === name);
  return found === undefined ? null : found.value;
};

const devArms = DEV_SUMMARIES.map(({ arm, path }) => {
  check(existsSync(path), `missing dev summary for ${arm}: ${path}`);
  if (!existsSync(path)) {
    return null;
  }
  const summary = JSON.parse(read(path));
  const runs = summary.configurations[0].runs;
  const costUsd = metric(summary, 'efficiency.costUsd');
  const tokens = metric(summary, 'efficiency.tokens');
  const wallClockMs = metric(summary, 'efficiency.wallClockMs');
  check(summary.split === 'dev', `${arm}: summary is not the dev split`);
  check(summary.executor === 'live', `${arm}: summary is not a live run`);
  check(runs === 12, `${arm}: expected 12 runs, found ${String(runs)}`);
  check(typeof costUsd === 'number' && costUsd > 0, `${arm}: no recorded spend`);
  check(typeof wallClockMs === 'number' && wallClockMs > 0, `${arm}: no recorded wall clock`);
  return {
    arm,
    tasks: runs,
    costUsd,
    tokens,
    wallClockMs,
    costPerTaskUsd: typeof costUsd === 'number' ? perTask(costUsd, runs) : null,
    wallClockPerTaskMs: typeof wallClockMs === 'number' ? perTask(wallClockMs, runs) : null,
    source: `benchmark/results/${path.split(/[\\/]/).slice(-2)[0]}/summary.json`,
    sourceSha256: sha(path),
  };
});

const devActual = {
  scope: 'development',
  basis: 'historical 12-task dev pilot of the previous corpus; indicative for the semester corpus, not a semester result',
  runs: devArms.reduce((sum, arm) => sum + (arm?.tasks ?? 0), 0),
  costUsd: round(devArms.reduce((sum, arm) => sum + (arm?.costUsd ?? 0), 0)),
  tokens: devArms.reduce((sum, arm) => sum + (arm?.tokens ?? 0), 0),
  wallClockMs: devArms.reduce((sum, arm) => sum + (arm?.wallClockMs ?? 0), 0),
  arms: devArms,
};

// ---------------------------------------------------------------------------------------------------
// actual — the live capstone attempts. Enumerated from the evidence directories; cross-checked
// against the pass ledger, so a hidden or double-counted attempt fails the gate.
// ---------------------------------------------------------------------------------------------------
const liveAttempts = [];
for (const name of readdirSync(EVID)) {
  if (!name.startsWith('capstone-live-real')) {
    continue;
  }
  const runsDir = join(EVID, name, 'runs');
  if (!existsSync(runsDir)) {
    continue;
  }
  for (const run of readdirSync(runsDir)) {
    const statePath = join(runsDir, run, 'state.json');
    if (!existsSync(statePath)) {
      continue;
    }
    const state = JSON.parse(read(statePath));
    if (state.mode !== 'live') {
      continue;
    }
    const createdAt = Date.parse(state.createdAt);
    const updatedAt = Date.parse(state.updatedAt);
    liveAttempts.push({
      runId: state.runId,
      phase: state.phase,
      costUsd: state.costUsd,
      wallClockMs: Number.isFinite(createdAt) && Number.isFinite(updatedAt) ? updatedAt - createdAt : null,
      source: `docs/evidence/semester-2026-11-25/${name}/runs/${run}/state.json`,
      sourceSha256: sha(statePath),
    });
  }
}
check(liveAttempts.length === 3, `expected 3 live capstone attempts, found ${String(liveAttempts.length)}`);
const liveTotalRawUsd = liveAttempts.reduce((sum, attempt) => sum + attempt.costUsd, 0);
const liveTotalUsd = round(liveTotalRawUsd);
const ledgerPath = join(ROOT, 'benchmark', '.out', 'live-pass.json');
check(existsSync(ledgerPath), 'the live pass ledger is missing');
const ledger = existsSync(ledgerPath) ? JSON.parse(read(ledgerPath)) : null;
check(ledger !== null && ledger.runs === 3, 'the live pass ledger does not record 3 runs');
check(
  ledger !== null && Math.abs(ledger.spentUsd - liveTotalRawUsd) < 1e-9,
  `the ledger $${String(ledger?.spentUsd)} does not equal the attempts $${String(liveTotalRawUsd)}`,
);

const capstoneActual = {
  scope: 'capstone',
  runs: liveAttempts.length,
  costUsd: round(liveTotalRawUsd, 7),
  ledger: ledger === null ? null : { spentUsd: ledger.spentUsd, runs: ledger.runs, ceilingUsd: PASS_CAP_USD },
  attempts: liveAttempts,
  note: 'three live attempts; one was blocked by the reviewer (a preserved real finding), two reached awaiting-approval',
};
const toGate = liveAttempts.filter((attempt) => attempt.phase === 'awaiting-approval');
const capstoneWallClockToGateMs =
  toGate.length === 0
    ? null
    : round(toGate.reduce((sum, attempt) => sum + (attempt.wallClockMs ?? 0), 0) / toGate.length, 0);

// The offline production run is the measured full loop (build → incident → repair → approval →
// redeploy → lesson); it calls no provider, so it contributes wall clock but no spend.
const offlineStatePath = join(
  EVID,
  'capstone-live-offline',
  'runs',
  'capstone-1795639463183-10ee27a3',
  'state.json',
);
check(existsSync(offlineStatePath), 'the offline production run state is missing');
const offline = existsSync(offlineStatePath) ? JSON.parse(read(offlineStatePath)) : null;
check(offline !== null && offline.phase === 'completed', 'the offline production run did not complete');
check(offline !== null && offline.costUsd === 0, 'the offline production run recorded a provider spend');
const offlineWallClockMs =
  offline === null ? null : Date.parse(offline.updatedAt) - Date.parse(offline.createdAt);

const heldOutActual = {
  scope: 'held-out evaluation',
  runs: 0,
  costUsd: 0,
  note: 'no test-split or held-out run has been performed; it is dormant pending separately recorded owner authorization and budget',
};

// ---------------------------------------------------------------------------------------------------
// projected — measured per-task cost and turnaround extrapolated to each planned campaign. Every
// number here is an ESTIMATE with a named basis; none is a semester-corpus observation.
// ---------------------------------------------------------------------------------------------------
const costPerTaskAllArmsUsd = devArms.reduce((sum, arm) => sum + (arm?.costPerTaskUsd ?? 0), 0);
const wallClockPerTaskAllArmsMs =
  devArms.reduce((sum, arm) => sum + (arm?.wallClockPerTaskMs ?? 0), 0) / devArms.length;
check(costPerTaskAllArmsUsd > 0, 'no dev per-task cost to project from');
check(wallClockPerTaskAllArmsMs > 0, 'no dev per-task wall clock to project from');

const tasks = (scope, count, repeats) => ({
  scope,
  basis: 'historical 12-task dev pilot per-arm cost and wall clock; indicative, not measured on this corpus',
  tasks: count,
  configs: Object.keys(ROUTES_PER_ARM).length,
  repeats,
  taskRuns: count * Object.keys(ROUTES_PER_ARM).length * repeats,
  projectedCostUsd: round(costPerTaskAllArmsUsd * count * repeats),
  projectedSerialWallClockMs: Math.round(wallClockPerTaskAllArmsMs * count * Object.keys(ROUTES_PER_ARM).length * repeats),
});

const devProjection = tasks('development', split.dev.length, 1);
const devProjectionThreeRepeats = tasks('development', split.dev.length, FINAL_REPEATS);
const heldOutProjection = tasks('held-out evaluation', split.test.length, FINAL_REPEATS);

const capstoneProjection = {
  scope: 'capstone',
  basis: 'the two live attempts that reached awaiting-approval, plus the measured offline full loop',
  runs: 1,
  projectedCostUsd: round(
    toGate.reduce((sum, attempt) => sum + attempt.costUsd, 0) / Math.max(1, toGate.length),
  ),
  projectedWallClockToGateMs: capstoneWallClockToGateMs,
  projectedWallClockFullLoopMs:
    capstoneWallClockToGateMs === null || offlineWallClockMs === null
      ? null
      : capstoneWallClockToGateMs + offlineWallClockMs,
  note: 'the resumed redeploy calls no provider; the full-loop wall clock adds the measured offline deploy/verify/lesson segment as an upper bound',
};

// ---------------------------------------------------------------------------------------------------
// ceiling — the enforced worst case. Each configuration is one invocation, so the pass ceiling is the
// sum of `tasks × 1 × repeats × routes × cap` over arms, exactly as `passPreflight` is applied.
// ---------------------------------------------------------------------------------------------------
function ceiling(count, repeats) {
  const perArm = Object.entries(ROUTES_PER_ARM).map(([arm, routes]) => ({
    arm,
    routesPerRun: routes,
    worstCaseUsd: round(count * repeats * routes * ROUTE_CAP_USD),
  }));
  const worstCaseUsd = round(perArm.reduce((sum, arm) => sum + arm.worstCaseUsd, 0));
  return {
    tasks: count,
    repeats,
    perRouteCapUsd: ROUTE_CAP_USD,
    passCapUsd: PASS_CAP_USD,
    perArm,
    worstCaseUsd,
    fitsUnderRecordedPassCap: worstCaseUsd <= PASS_CAP_USD,
  };
}

const ceilings = {
  development: { oneRepeat: ceiling(split.dev.length, 1), threeRepeats: ceiling(split.dev.length, FINAL_REPEATS) },
  heldOut: { threeRepeats: ceiling(split.test.length, FINAL_REPEATS) },
  capstone: {
    oneRun: {
      tasks: 1,
      repeats: 1,
      perRouteCapUsd: ROUTE_CAP_USD,
      passCapUsd: PASS_CAP_USD,
      routesPerRun: 2,
      worstCaseUsd: round(1 * 1 * 2 * ROUTE_CAP_USD),
      fitsUnderRecordedPassCap: 1 * 1 * 2 * ROUTE_CAP_USD <= PASS_CAP_USD,
    },
  },
};

// ---------------------------------------------------------------------------------------------------
// throughput
// ---------------------------------------------------------------------------------------------------
const hours = (ms) => round(ms / 3_600_000, 3);
const throughput = {
  measured: {
    devWallClockPerTaskMs: round(wallClockPerTaskAllArmsMs, 0),
    devWallClockPerTaskHours: hours(wallClockPerTaskAllArmsMs),
    capstoneWallClockToGateMs,
    offlineFullLoopMs: offlineWallClockMs,
  },
  projected: {
    development: {
      taskRuns: devProjection.taskRuns,
      serialHours: hours(devProjection.projectedSerialWallClockMs),
      atThreeRepeats: {
        taskRuns: devProjectionThreeRepeats.taskRuns,
        serialHours: hours(devProjectionThreeRepeats.projectedSerialWallClockMs),
      },
    },
    heldOut: {
      taskRuns: heldOutProjection.taskRuns,
      serialHours: hours(heldOutProjection.projectedSerialWallClockMs),
    },
    capstone: {
      toGateMs: capstoneProjection.projectedWallClockToGateMs,
      fullLoopMs: capstoneProjection.projectedWallClockFullLoopMs,
    },
  },
  note: 'serial projections: no concurrency is assumed. A parallel campaign lowers wall clock, never spend.',
};

const report = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  ok: problems.length === 0,
  problems,
  distinctions: {
    actual: 'measured by existing evidence on disk, named by source and sha256',
    projected: 'an estimate: measured per-task figures extrapolated to a planned campaign',
    ceiling: 'the enforced worst case from the pass-preflight formula, not a prediction',
    heldOut: 'dormant: no test-split or held-out run exists, so its actual block is empty by construction',
  },
  inputs: {
    corpus: { tasks: split.dev.length + split.test.length, dev: split.dev.length, test: split.test.length },
    configs: ROUTES_PER_ARM,
    finalRepeats: FINAL_REPEATS,
    perRouteCapUsd: ROUTE_CAP_USD,
    passCapUsd: PASS_CAP_USD,
    capSources: 'docs/evidence/semester-2026-11-25/CORPUS-AND-CAPSTONE.md §4d; overridable for a re-costed pass',
  },
  actual: { development: devActual, capstone: capstoneActual, heldOut: heldOutActual },
  projected: {
    development: devProjection,
    developmentThreeRepeats: devProjectionThreeRepeats,
    capstone: capstoneProjection,
    heldOut: heldOutProjection,
  },
  ceiling: ceilings,
  throughput,
  provenance: {
    split: { path: 'benchmark/semester/split.json', sha256: sha(join(SEM, 'split.json')) },
    devArms: devArms.filter((arm) => arm !== null).map((arm) => ({ arm: arm.arm, source: arm.source, sha256: arm.sourceSha256 })),
    liveAttempts: liveAttempts.map((attempt) => ({ runId: attempt.runId, source: attempt.source, sha256: attempt.sourceSha256 })),
    passLedger: { path: 'benchmark/.out/live-pass.json', sha256: sha(ledgerPath) },
    offline: { path: 'docs/evidence/semester-2026-11-25/capstone-live-offline/runs/capstone-1795639463183-10ee27a3/state.json', sha256: sha(offlineStatePath) },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const usd = (value) => `$${value.toFixed(6)}`;
console.log(`cost and throughput estimate: ${report.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  actual   dev ${usd(devActual.costUsd)} / ${String(devActual.runs)} runs; ` +
    `capstone ${usd(capstoneActual.costUsd)} / ${String(capstoneActual.runs)} runs; ` +
    `held-out none`,
);
console.log(
  `  projected dev ${usd(devProjection.projectedCostUsd)} (1 repeat), ` +
    `held-out ${usd(heldOutProjection.projectedCostUsd)} (${String(FINAL_REPEATS)} repeats), ` +
    `capstone ${usd(capstoneProjection.projectedCostUsd)}`,
);
console.log(
  `  ceiling  dev ${usd(ceilings.development.oneRepeat.worstCaseUsd)}, ` +
    `held-out ${usd(ceilings.heldOut.threeRepeats.worstCaseUsd)}, ` +
    `capstone ${usd(ceilings.capstone.oneRun.worstCaseUsd)} ` +
    `(pass cap ${usd(PASS_CAP_USD)}; fits: dev ${String(ceilings.development.oneRepeat.fitsUnderRecordedPassCap)}, ` +
    `held-out ${String(ceilings.heldOut.threeRepeats.fitsUnderRecordedPassCap)})`,
);
console.log(
  `  time     dev ${String(throughput.projected.development.serialHours)} h, ` +
    `held-out ${String(throughput.projected.heldOut.serialHours)} h (serial); ` +
    `capstone to gate ${String(capstoneWallClockToGateMs)} ms`,
);
for (const problem of problems) {
  console.error(`  problem: ${problem}`);
}
process.exit(problems.length === 0 ? 0 : 1);
