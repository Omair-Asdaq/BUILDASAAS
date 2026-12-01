#!/usr/bin/env node
/**
 * A reproducible cost ceiling and throughput estimate for the seven configurations the authoritative
 * two-page proposal requires, derived from evidence already on disk.
 *
 * It is a gate, not a guess: it re-reads the recorded dev-arm summaries, the live capstone states, the
 * dev campaign rows and the pass ledger, refuses if a source is missing or has changed, **re-derives every
 * arm's route count from the compiled configuration code** (`resolveProtocolArm` + `routesPerRun`) and
 * refuses if the campaign model disagrees, then writes one machine-readable artifact. It separates five
 * things that must never be conflated:
 *
 *   actual    — dollars and milliseconds the evidence *measured* (or, for held-out, that no run exists)
 *   ledger    — the shared pass ledger, attributed per scope: the capstone and the dev campaign are named
 *               separately, a double count is refused, and any spend the evidence does not explain is
 *               reported as `unattributed` rather than hidden
 *   projected — an estimate: measured per-task cost/turnaround extrapolated to a planned campaign
 *   ceiling   — the enforced worst case, `tasks × repeats × routes-per-run × per-route cap` per arm,
 *               summed **additively** over the seven arm invocations, exactly as `passPreflight` bounds
 *               each one
 *   assumptions — the named basis of every projection, printed in the artifact so a reader can reject it
 *
 * The seven arms are A, B and prospective C-revised (adaptive D) plus the four mandatory ablations:
 * no-memory, no-independent-reviewer, no-governance and no-research (`requirements.json`
 * `evaluation.arms`). The per-arm route counts come from `benchmark/src/campaign-arms.ts`, compiled to
 * `benchmark/dist/campaign-arms.js`; this script refuses if that build output is absent or if any arm's
 * declared routes differ from what the real resolver computes.
 *
 * The recorded caps are the ones the live capstone ran under: LIVE_BUDGET_CAP_USD=$0.50 and
 * LIVE_PASS_CAP_USD=$2.00 (docs/evidence/semester-2026-11-25/CORPUS-AND-CAPSTONE.md §4d). They can be
 * overridden to re-cost a differently authorised campaign; the defaults are the recorded ones.
 *
 * No model call, no paid provider, no Docker, no test split. The held-out numbers are projections only:
 * no held-out run has been performed and this script never performs one.
 *
 * Usage: pnpm verify:cost        (builds the benchmark first, then runs this)
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SEM = join(ROOT, 'benchmark', 'semester');
const DIST = join(ROOT, 'benchmark', 'dist');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.COST_ESTIMATE_OUT ?? join(EVID, 'COST-AND-THROUGHPUT.json');

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const fail = (message) => {
  console.error(`cost estimate refused — ${message}`);
  process.exit(1);
};
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const round = (value, places = 6) => Number(value.toFixed(places));
const perTask = (total, count) => total / count;

// ---------------------------------------------------------------------------------------------------
// The seven-arm campaign model. It lives in compiled code so it cannot drift from the configuration
// the runner actually uses; a missing build is a refusal, not a silent fallback to a guess.
// ---------------------------------------------------------------------------------------------------
for (const module of ['campaign-arms.js', 'protocol.js', 'live-executor.js', 'ledger-attribution.js']) {
  if (!existsSync(join(DIST, module))) {
    fail(`benchmark build output is missing (${module}); run \`pnpm --filter @buildasaas/benchmark build\` first`);
  }
}
const { CAMPAIGN_ARMS, REQUIRED_ABLATIONS, HELDOUT_TASKS, FINAL_REPEATS, campaignCeiling } = await import(
  new URL(`file://${join(DIST, 'campaign-arms.js').replace(/\\/gu, '/')}`).href
);
const { resolveProtocolArm } = await import(
  new URL(`file://${join(DIST, 'protocol.js').replace(/\\/gu, '/')}`).href
);
const { routesPerRun } = await import(
  new URL(`file://${join(DIST, 'live-executor.js').replace(/\\/gu, '/')}`).href
);

check(CAMPAIGN_ARMS.length === 7, `the campaign model has ${String(CAMPAIGN_ARMS.length)} arms, expected 7`);
for (const id of REQUIRED_ABLATIONS) {
  check(CAMPAIGN_ARMS.some((arm) => arm.id === id), `the campaign model is missing the required ablation ${id}`);
}
// Re-derive each arm's routes from the real resolver; a mismatch is a refusal, never a warning.
const rederived = CAMPAIGN_ARMS.map((arm) => {
  const resolved = resolveProtocolArm({
    arm: arm.arm,
    ablations: arm.ablations,
    environment: 'sandbox',
    sets: ['semester-policy'],
  });
  const routes = routesPerRun(resolved.configuration);
  check(
    routes === arm.routesPerRun,
    `${arm.id}: the campaign model says ${String(arm.routesPerRun)} route(s) but the resolver computes ${String(routes)}`,
  );
  check(
    resolved.configuration.id === arm.configurationId,
    `${arm.id}: the campaign model says configuration ${arm.configurationId} but the resolver returns ${resolved.configuration.id}`,
  );
  return { id: arm.id, ablations: arm.ablations, configurationId: resolved.configuration.id, routesPerRun: routes };
});
const totalRoutes = rederived.reduce((sum, arm) => sum + arm.routesPerRun, 0);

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

const split = JSON.parse(read(join(SEM, 'split.json')));
check(split.dev.length === 52, `expected 52 dev tasks, found ${String(split.dev.length)}`);
check(split.test.length === HELDOUT_TASKS, `expected ${String(HELDOUT_TASKS)} held-out tasks, found ${String(split.test.length)}`);

// ---------------------------------------------------------------------------------------------------
// actual — the historical dev arms (12 tasks each). These are a different corpus from the semester
// one, so they are the *basis* of a projection, never a semester result. Only A, B and C-revised were
// ever measured; the four ablations have no recorded run, and every projection for them says so.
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
  armsMeasured: ['A', 'B', 'C-revised'],
  basis: 'historical 12-task dev pilot of the previous corpus; indicative for the semester corpus, not a semester result',
  runs: devArms.reduce((sum, arm) => sum + (arm?.tasks ?? 0), 0),
  costUsd: round(devArms.reduce((sum, arm) => sum + (arm?.costUsd ?? 0), 0)),
  tokens: devArms.reduce((sum, arm) => sum + (arm?.tokens ?? 0), 0),
  wallClockMs: devArms.reduce((sum, arm) => sum + (arm?.wallClockMs ?? 0), 0),
  arms: devArms,
};

const measuredByArm = new Map(devArms.filter((arm) => arm !== null).map((arm) => [arm.arm, arm]));

/**
 * Per-task cost/turnaround for **one arm**. A measured arm uses its own dev pilot. The four ablations
 * were never run, so each is approximated by C-revised: an ablation removes one capability on the same
 * routes, so the full arm is a conservative stand-in — it never assumes an ablation is cheaper.
 * This assumption is printed in the artifact rather than buried here.
 */
function armPerTask(id) {
  const measured = measuredByArm.get(id);
  if (measured !== undefined) {
    return {
      arm: id,
      basis: 'measured (historical 12-task dev pilot)',
      costPerTaskUsd: measured.costPerTaskUsd,
      wallClockPerTaskMs: measured.wallClockPerTaskMs,
    };
  }
  const cRevised = measuredByArm.get('C-revised');
  return {
    arm: id,
    basis: 'estimated: approximated by the measured C-revised arm (ablations share its routes; never assumed cheaper)',
    costPerTaskUsd: cRevised?.costPerTaskUsd ?? null,
    wallClockPerTaskMs: cRevised?.wallClockPerTaskMs ?? null,
  };
}
const armBasis = CAMPAIGN_ARMS.map((arm) => armPerTask(arm.id));
const costPerTaskSevenArmsUsd = armBasis.reduce((sum, arm) => sum + (arm.costPerTaskUsd ?? 0), 0);
const wallClockPerTaskSevenArmsMs = armBasis.reduce((sum, arm) => sum + (arm.wallClockPerTaskMs ?? 0), 0);
check(costPerTaskSevenArmsUsd > 0, 'no per-task cost to project from');
check(wallClockPerTaskSevenArmsMs > 0, 'no per-task wall clock to project from');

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

// ---------------------------------------------------------------------------------------------------
// The shared pass ledger holds every live run this checkout made, not only the capstone: the three
// capstone attempts **and** the semester development campaign. It must be attributed per scope, never
// reconciled against one scope as if the others did not exist. `attributeLedger` (compiled from
// `benchmark/src/ledger-attribution.ts`) is the rule; it refuses a double count and a claim larger than
// the ledger, and it reports unexplained spend honestly rather than hiding it.
// ---------------------------------------------------------------------------------------------------
const { attributeLedger } = await import(
  new URL(`file://${join(DIST, 'ledger-attribution.js').replace(/\\/gu, '/')}`).href
);
// The live pass ledger is local, gitignored run state. `COST_ESTIMATE_LEDGER` names a different one,
// which is how a test states its own spend instead of asserting against whatever this machine has run.
const ledgerPath = resolve(
  ROOT,
  process.env.COST_ESTIMATE_LEDGER ?? join('benchmark', '.out', 'live-pass.json'),
);
const ledger = existsSync(ledgerPath) ? JSON.parse(read(ledgerPath)) : null;

// The development campaign is on disk as one directory per invocation under benchmark/results/. Each row
// is one run; the directory name is the run key's prefix, so a run from two directories is one key.
const RESULTS = join(ROOT, 'benchmark', 'results');
const devCampaignDirs = existsSync(RESULTS)
  ? readdirSync(RESULTS).filter(
      (name) => name.startsWith('dev-campaign') && existsSync(join(RESULTS, name, 'results.partial.jsonl')),
    )
  : [];
const devCampaignRows = [];
for (const name of devCampaignDirs) {
  const partial = join(RESULTS, name, 'results.partial.jsonl');
  for (const line of read(partial).split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const row = JSON.parse(line);
    devCampaignRows.push({
      key: `${name}/${row.taskId}__${row.configuration}__${String(row.repeat)}`,
      costUsd: typeof row.efficiency?.costUsd === 'number' ? row.efficiency.costUsd : 0,
      source: `benchmark/results/${name}/results.partial.jsonl`,
    });
  }
}
const capstoneScope = {
  id: 'capstone',
  runs: liveAttempts.length,
  costUsd: round(liveTotalRawUsd, 8),
  basis: 'three live capstone attempts, enumerated from each run state.json',
  sources: liveAttempts.map((attempt) => attempt.source),
  runKeys: liveAttempts.map((attempt) => `capstone/${attempt.runId}`),
};
const devScope =
  devCampaignRows.length === 0
    ? null
    : {
        id: 'development-campaign',
        runs: devCampaignRows.length,
        costUsd: round(devCampaignRows.reduce((sum, row) => sum + row.costUsd, 0), 8),
        basis:
          'recorded semester dev campaign rows (C-revised / adaptive D), enumerated from each invocation’s results.partial.jsonl',
        sources: [...new Set(devCampaignRows.map((row) => row.source))],
        runKeys: devCampaignRows.map((row) => row.key),
      };
const attribution = attributeLedger({
  ledger: ledger === null ? null : { spentUsd: ledger.spentUsd, runs: ledger.runs },
  scopes: [capstoneScope, ...(devScope === null ? [] : [devScope])],
});
if (attribution.present) {
  for (const problem of attribution.problems) {
    check(false, `live pass ledger attribution: ${problem}`);
  }
} else {
  // A missing ledger is an absence, named in the artifact, not a silent pass.
  check(false, 'the live pass ledger is missing; its spend cannot be reconciled');
}

const capstoneActual = {
  scope: 'capstone',
  runs: liveAttempts.length,
  costUsd: round(liveTotalRawUsd, 7),
  ledger:
    ledger === null
      ? null
      : {
          spentUsd: ledger.spentUsd,
          runs: ledger.runs,
          ceilingUsd: PASS_CAP_USD,
          attributedToThisScopeUsd: capstoneScope.costUsd,
        },
  attempts: liveAttempts,
  note: 'three live attempts; one was blocked by the reviewer (a preserved real finding), two reached awaiting-approval',
};
const devCampaignActual =
  devScope === null
    ? null
    : {
        scope: 'development-campaign',
        runs: devScope.runs,
        costUsd: devScope.costUsd,
        basis: devScope.basis,
        sources: devScope.sources,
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
// projected — measured per-task cost and turnaround extrapolated to the seven-arm campaign. Every
// number here is an ESTIMATE with a named basis; none is a semester-corpus observation.
// ---------------------------------------------------------------------------------------------------
function project(scope, count, repeats) {
  return {
    scope,
    tasks: count,
    arms: CAMPAIGN_ARMS.length,
    repeats,
    taskRuns: count * CAMPAIGN_ARMS.length * repeats,
    projectedCostUsd: round(costPerTaskSevenArmsUsd * count * repeats),
    projectedSerialWallClockMs: Math.round(wallClockPerTaskSevenArmsMs * count * repeats),
    basis: 'sum over the seven arms of the measured per-task figure; the four ablations are approximated by C-revised',
  };
}

const devProjectionOneRepeat = project('development', split.dev.length, 1);
const devProjectionThreeRepeats = project('development', split.dev.length, FINAL_REPEATS);
const heldOutProjection = project('held-out evaluation', split.test.length, FINAL_REPEATS);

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
// ceiling — the enforced worst case, summed additively over the seven arm invocations. Each arm is one
// `run` invocation, so its bound is the `passPreflight` formula with configs = 1.
// ---------------------------------------------------------------------------------------------------
const ceilingFor = (count, repeats) =>
  campaignCeiling({ tasks: count, repeats, perRouteCapUsd: ROUTE_CAP_USD, passCapUsd: PASS_CAP_USD });

const ceilings = {
  development: {
    oneRepeat: ceilingFor(split.dev.length, 1),
    threeRepeats: ceilingFor(split.dev.length, FINAL_REPEATS),
  },
  heldOut: { threeRepeats: ceilingFor(split.test.length, FINAL_REPEATS) },
  capstone: {
    oneRun: {
      tasks: 1,
      repeats: 1,
      routesPerRun: 2,
      perRouteCapUsd: ROUTE_CAP_USD,
      passCapUsd: PASS_CAP_USD,
      worstCaseUsd: round(2 * ROUTE_CAP_USD),
      fitsUnderRecordedPassCap: 2 * ROUTE_CAP_USD <= PASS_CAP_USD,
    },
  },
};

// ---------------------------------------------------------------------------------------------------
// throughput
// ---------------------------------------------------------------------------------------------------
const hours = (ms) => round(ms / 3_600_000, 3);
const throughput = {
  measured: {
    devWallClockPerTaskPerArmMs: devArms.map((arm) => (arm === null ? null : round(arm.wallClockPerTaskMs, 0))),
    devWallClockPerTaskSevenArmsMs: round(wallClockPerTaskSevenArmsMs, 0),
    capstoneWallClockToGateMs,
    offlineFullLoopMs: offlineWallClockMs,
  },
  projected: {
    development: {
      taskRuns: devProjectionOneRepeat.taskRuns,
      serialHours: hours(devProjectionOneRepeat.projectedSerialWallClockMs),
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
  assumptions: [
    'serial projections: no concurrency is assumed. A parallel campaign lowers wall clock, never spend.',
    'ablation wall clock and cost are approximated by the measured C-revised arm; a capability removed is not assumed cheaper.',
    'the historical dev pilot ran 12 tasks per arm on the previous corpus; it is an indicative basis, not a semester measurement.',
  ],
};

const report = {
  schemaVersion: 2,
  ok: problems.length === 0,
  problems,
  distinctions: {
    actual: 'measured by existing evidence on disk, named by source and sha256',
    ledger:
      'the shared pass ledger attributed per scope: capstone and dev campaign are named; a double count is refused and unexplained spend is reported as unattributed, never hidden',
    projected: 'an estimate: measured per-task figures extrapolated to the seven-arm campaign',
    ceiling: 'the enforced worst case from the pass-preflight formula, summed additively over the seven arms',
    heldOut: 'dormant: no test-split or held-out run exists, so its actual block is empty by construction',
  },
  assumptions: {
    campaign: `the seven configurations the proposal requires: ${CAMPAIGN_ARMS.map((arm) => arm.id).join(', ')}`,
    repeats: `${String(FINAL_REPEATS)} repeats per arm, as requirements.json evaluation.testRepeats states`,
    heldOutTasks: `${String(HELDOUT_TASKS)} held-out (test) tasks, as split.json and requirements.json state`,
    routesSource:
      'each arm’s routes are re-derived from benchmark/dist (resolveProtocolArm + routesPerRun); a mismatch is a refusal',
    ablationBasis:
      'the four ablations have no recorded run; each is approximated by the measured C-revised per-task cost and wall clock',
    additive:
      'each arm is one run invocation, so the campaign ceiling is the additive sum of every arm’s passPreflight worst case',
  },
  inputs: {
    corpus: { tasks: split.dev.length + split.test.length, dev: split.dev.length, test: split.test.length },
    arms: rederived,
    totalRoutes,
    finalRepeats: FINAL_REPEATS,
    perRouteCapUsd: ROUTE_CAP_USD,
    passCapUsd: PASS_CAP_USD,
    capSources: 'docs/evidence/semester-2026-11-25/CORPUS-AND-CAPSTONE.md §4d; overridable for a re-costed campaign',
  },
  actual: {
    development: devActual,
    developmentCampaign: devCampaignActual,
    capstone: capstoneActual,
    heldOut: heldOutActual,
  },
  projected: {
    development: devProjectionOneRepeat,
    developmentThreeRepeats: devProjectionThreeRepeats,
    capstone: capstoneProjection,
    heldOut: heldOutProjection,
    perArm: armBasis,
  },
  ceiling: ceilings,
  throughput,
  passLedger: {
    present: attribution.present,
    path: 'benchmark/.out/live-pass.json',
    ledger: attribution.ledger,
    attributed: attribution.attributed,
    scopes: attribution.scopes.map((scope) => ({
      id: scope.id,
      runs: scope.runs,
      costUsd: scope.costUsd,
      basis: scope.basis,
      sources: scope.sources,
    })),
    unattributed: attribution.unattributed,
    rule:
      'the shared ledger is attributed per scope; a double count or a claim larger than the ledger is refused, and unexplained spend is reported, not hidden',
  },
  provenance: {
    split: { path: 'benchmark/semester/split.json', sha256: sha(join(SEM, 'split.json')) },
    campaignModel: { path: 'benchmark/src/campaign-arms.ts', dist: 'benchmark/dist/campaign-arms.js', sha256: sha(join(DIST, 'campaign-arms.js')) },
    devArms: devArms.filter((arm) => arm !== null).map((arm) => ({ arm: arm.arm, source: arm.source, sha256: arm.sourceSha256 })),
    liveAttempts: liveAttempts.map((attempt) => ({ runId: attempt.runId, source: attempt.source, sha256: attempt.sourceSha256 })),
    // The ledger is local, gitignored run state, so a clean checkout has none. Absence is a fact to
    // report ("no spend recorded"), not a crash: the estimate's own inputs are all in the repository.
    passLedger: {
      path: 'benchmark/.out/live-pass.json',
      present: existsSync(ledgerPath),
      sha256: existsSync(ledgerPath) ? sha(ledgerPath) : null,
    },
    offline: { path: 'docs/evidence/semester-2026-11-25/capstone-live-offline/runs/capstone-1795639463183-10ee27a3/state.json', sha256: sha(offlineStatePath) },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const usd = (value) => `$${value.toFixed(6)}`;
console.log(`cost and throughput estimate (${String(CAMPAIGN_ARMS.length)} arms, ${String(totalRoutes)} routes): ${report.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  actual    dev pilot ${usd(devActual.costUsd)} / ${String(devActual.runs)} runs (A/B/C-revised only); ` +
    (devCampaignActual === null
      ? 'dev campaign none; '
      : `dev campaign ${usd(devCampaignActual.costUsd)} / ${String(devCampaignActual.runs)} runs; `) +
    `capstone ${usd(capstoneActual.costUsd)} / ${String(capstoneActual.runs)} runs; held-out none`,
);
console.log(
  `  ledger    ${attribution.present ? `$${String(attribution.ledger.spentUsd)} / ${String(attribution.ledger.runs)} runs` : 'absent'}; ` +
    `attributed $${String(attribution.attributed.spentUsd)} / ${String(attribution.attributed.runs)} runs across ` +
    `${String(attribution.scopes.length)} scope(s); unattributed $${String(attribution.unattributed.spentUsd)} / ` +
    `${String(attribution.unattributed.runs)} runs`,
);
console.log(
  `  projected dev ${usd(devProjectionOneRepeat.projectedCostUsd)} (1 repeat), ` +
    `held-out ${usd(heldOutProjection.projectedCostUsd)} (${String(FINAL_REPEATS)} repeats), ` +
    `capstone ${usd(capstoneProjection.projectedCostUsd)}`,
);
console.log(
  `  ceiling   dev ${usd(ceilings.development.oneRepeat.worstCaseUsd)} (1 repeat) / ` +
    `${usd(ceilings.development.threeRepeats.worstCaseUsd)} (3), ` +
    `held-out ${usd(ceilings.heldOut.threeRepeats.worstCaseUsd)} (3), ` +
    `capstone ${usd(ceilings.capstone.oneRun.worstCaseUsd)} ` +
    `(pass cap ${usd(PASS_CAP_USD)}; fits: held-out ${String(ceilings.heldOut.threeRepeats.fitsUnderRecordedPassCap)})`,
);
console.log(
  `  time      dev ${String(throughput.projected.development.serialHours)} h, ` +
    `held-out ${String(throughput.projected.heldOut.serialHours)} h (serial); ` +
    `capstone to gate ${String(capstoneWallClockToGateMs)} ms`,
);
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
  console.error('  a projection is refused while the campaign model disagrees with the configuration code');
}
process.exit(problems.length === 0 ? 0 : 1);
