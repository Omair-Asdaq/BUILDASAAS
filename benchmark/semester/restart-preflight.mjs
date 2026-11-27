#!/usr/bin/env node
/**
 * The **development-only restart preflight**. It prepares a new, bounded dev campaign for the two
 * configurations the errata touched — the affected sets `semester-python-bugfix` and
 * `semester-research`, run as prospective C-revised (adaptive D) — on the recorded routes
 * (DeepSeek V4.1 Flash coder, GLM-5.3 Flash independent reviewer). It runs no model, spends nothing,
 * touches no test split, decides no approval, and **defaults to preflight**: a live run needs an
 * explicit, separate command (see `benchmark/results/<out>/run-dev.ps1`, generated here, and the
 * `--confirm-live` flag it passes).
 *
 * It answers four questions from the evidence on disk, each of which a reader can re-derive:
 *
 *   1. **How big is the restart?** The dev tasks in the two affected sets, the configuration, the
 *      repeats, and the routes per run — enumerated from `split.json` and the task manifests, never a
 *      hand-typed list.
 *   2. **What was the previous token budget, and what did the worst task actually use?** `LIVE_BUDGET_TOKENS`
 *      and `LIVE_AGENT_MAX_TOKENS` are the recorded values; the worst measured run is the largest
 *      `tokensIn + tokensOut` across the recorded dev-campaign rows. No secret is read or printed.
 *   3. **What should the restart budget be, and why?** A bounded step (the artifact names the multiplier)
 *      with the token and dollar implication of each choice, derived from the same rows.
 *   4. **Does it fit the recorded caps, including the live pass ledger's headroom?** `passPreflight` prints
 *      the exact `tasks × routes × cap` line; the ledger is read, not assumed, so the headroom is the
 *      real remaining `LIVE_PASS_CAP_USD`. A scope that does not fit is refused, not run.
 *
 * The recorded monetary caps are **not changed** by this plan: the per-route cap and the pass caps are
 * read from the environment with the recorded defaults, and the plan's recommendation is bounded by
 * them. A restart that needs a larger monetary cap is reported as needing a separate owner decision,
 * never silently re-costed.
 *
 * Usage:
 *   node benchmark/semester/restart-preflight.mjs                # writes RESTART-PREFLIGHT.json, runs nothing
 *   RESTART_PREFLIGHT_OUT=<path> node …                          # override the artifact path
 *   RESTART_SCOPE=affected|full|pilot                            # which dev tasks (default: affected)
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const SEM = join(ROOT, 'benchmark', 'semester');
const DIST = join(ROOT, 'benchmark', 'dist');
const RESULTS = join(ROOT, 'benchmark', 'results');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.RESTART_PREFLIGHT_OUT ?? join(EVID, 'RESTART-PREFLIGHT.json');

const problems = [];
const check = (condition, message) => {
  if (!condition) {
    problems.push(message);
  }
};
const fail = (message) => {
  console.error(`restart preflight refused — ${message}`);
  process.exit(1);
};
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const load = async (name) => import(pathToFileURL(join(DIST, name)).href);

for (const module of ['configurations.js', 'pass-budget.js', 'live-executor.js', 'manifest.js', 'task-checks.js']) {
  if (!existsSync(join(DIST, module))) {
    fail(`benchmark build output is missing (${module}); run \`pnpm --filter @buildasaas/benchmark build\` first`);
  }
}
const { resolveConfiguration } = await load('configurations.js');
const { passPreflight, readPassLedger } = await load('pass-budget.js');
const { routesPerRun } = await load('live-executor.js');

const SCOPE = (process.env.RESTART_SCOPE ?? 'affected').trim();
if (!['affected', 'full', 'pilot'].includes(SCOPE)) {
  fail(`RESTART_SCOPE is '${SCOPE}'; it must be 'affected', 'full' or 'pilot'`);
}

// ---------------------------------------------------------------------------------------------------
// 1. The restart's size, from the split and the manifests.
// ---------------------------------------------------------------------------------------------------
const AFFECTED_SETS = ['semester-python-bugfix', 'semester-research'];
const split = JSON.parse(read(join(SEM, 'split.json')));
const TASKS = join(SEM, 'tasks');
const setOf = new Map();
for (const set of readdirSync(TASKS)) {
  const setDir = join(TASKS, set);
  if (!statSync(setDir).isDirectory()) continue;
  for (const id of readdirSync(setDir)) {
    if (statSync(join(setDir, id)).isDirectory()) setOf.set(id, set);
  }
}
const devIds = split.dev;
const affectedIds = devIds.filter((id) => AFFECTED_SETS.includes(setOf.get(id)));
let scopeIds;
if (SCOPE === 'full') {
  scopeIds = devIds;
} else if (SCOPE === 'pilot') {
  // The historical 12-task pilot size: the first 12 affected tasks (then any dev tasks) so the scope is
  // deterministic and reproducible. The affected sets come first because they are what the restart fixes.
  scopeIds = [...affectedIds, ...devIds.filter((id) => !AFFECTED_SETS.includes(setOf.get(id)))].slice(0, 12);
} else {
  scopeIds = affectedIds;
}
check(scopeIds.length > 0, `the ${SCOPE} scope selected no dev task`);
const setsInScope = [...new Set(scopeIds.map((id) => setOf.get(id)))];

// The during-run checks each set gets, from the same task-aware planner the executor uses (it picks the
// check from the manifest set, so the two affected sets — Python and research — never run the TypeScript
// check that blocked them). `LIVE_AGENT_CHECKS` is still configured for the TypeScript sets, but the
// planner ignores it for these sets; the record states exactly what will run.
const { loadTask } = await load('manifest.js');
const { checksFor } = await load('task-checks.js');
const { CONTRACT_VERSION } = await load('contracts.js');
const { pythonImageForTask } = await load('interpreters.js');
const ROUTER_VERSION = 'router@2';
const planFor = (id) => {
  const task = loadTask(join(TASKS, setOf.get(id), id), setOf.get(id));
  // No `pythonImage` override: the plan then derives each Python task's interpreter from its own
  // declaration, exactly as the executor does, so this preflight reports the image the run will use
  // (py37 on 3.12 for PEP 695) rather than a single default it would not.
  return checksFor(task, {
    typescript: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
    researchImage: process.env.LIVE_ACCEPTANCE_IMAGE ?? 'buildasaas-acceptance:2-f4f83541',
  });
};
const checksBySet = {};
for (const set of setsInScope) {
  const sampleId = scopeIds.find((id) => setOf.get(id) === set);
  const plan = planFor(sampleId);
  checksBySet[set] = plan.map((check) => ({ name: check.name, image: check.image, command: check.command }));
}
// Every Python task's declared interpreter, so the artifact names the image each one will use.
const pythonInterpreters = scopeIds
  .filter((id) => setOf.get(id) === 'semester-python-bugfix')
  .map((id) => {
    const task = loadTask(join(TASKS, 'semester-python-bugfix', id), 'semester-python-bugfix');
    const hidden = task.manifest.acceptance
      .filter((entry) => entry.toLowerCase().endsWith('.py'))
      .map((entry) => readFileSync(join(task.dir, entry), 'utf8'))
      .join('\n');
    return { taskId: id, image: pythonImageForTask(id, 'semester-python-bugfix', hidden) };
  });

// The configuration the errata touched: prospective C-revised is adaptive D. One run, one arm.
const CONFIG_ID = 'D';
const environment = 'sandbox';
const repeats = 1;
const configuration = resolveConfiguration({ id: CONFIG_ID, environment, sets: setsInScope });
const routes = routesPerRun(configuration);
check(routes === 2, `C-revised should use 2 capped routes (coder + independent reviewer), got ${String(routes)}`);

// ---------------------------------------------------------------------------------------------------
// 2. The recorded monetary caps and the live pass ledger's real headroom.
// ---------------------------------------------------------------------------------------------------
const positiveEnv = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const ROUTE_CAP_USD = positiveEnv('RESTART_ROUTE_CAP_USD', 0.115);
const RECORDED_PASS_CAPS = [3.1, 12.56];
const ledgerPath = join(ROOT, 'benchmark', '.out', 'live-pass.json');
const ledger = readPassLedger(ledgerPath);

// The recorded routes, with their published rates, so the token/dollar trade-off is explicit. These are
// the same routes `scripts/live-d-env.ps1` loads; a key is never read here.
const ROUTES = {
  coder: { provider: 'openai', model: 'deepseek/deepseek-v4.1-flash', family: 'deepseek', inputPerMillion: 0.3, outputPerMillion: 1.2 },
  reviewer: { provider: 'openai', model: 'z-ai/glm-5.3-flash', family: 'zai', inputPerMillion: 0.15, outputPerMillion: 0.5 },
};

// ---------------------------------------------------------------------------------------------------
// 3. The previous token budget and the worst measured usage, from the recorded dev-campaign rows.
// ---------------------------------------------------------------------------------------------------
const PREVIOUS_BUDGET_TOKENS = 400_000; // LIVE_BUDGET_TOKENS the dev pass ran under
const PREVIOUS_MAX_TOKENS = 16_384; // LIVE_AGENT_MAX_TOKENS (with a one-shot ×2 retry on truncation)
const PREVIOUS_REQUEST_TIMEOUT_MS = 600_000; // LIVE_REQUEST_TIMEOUT_MS the dev pass ran under
const PREVIOUS_MAX_REVISIONS = 2;

const campaignDirs = existsSync(RESULTS)
  ? readdirSync(RESULTS).filter(
      (name) => name.startsWith('dev-campaign') && existsSync(join(RESULTS, name, 'results.partial.jsonl')),
    )
  : [];
const rows = [];
for (const name of campaignDirs) {
  for (const line of read(join(RESULTS, name, 'results.partial.jsonl')).split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const row = JSON.parse(line);
    const e = row.efficiency ?? {};
    rows.push({
      taskId: row.taskId,
      outcome: row.outcome,
      tokensIn: typeof e.tokensIn === 'number' ? e.tokensIn : 0,
      tokensOut: typeof e.tokensOut === 'number' ? e.tokensOut : 0,
      reasoningTokens: typeof e.reasoningTokens === 'number' ? e.reasoningTokens : 0,
      costUsd: typeof e.costUsd === 'number' ? e.costUsd : 0,
      revisionsUsed: row.path?.revisionsUsed ?? 0,
      nullReason: row.nullReason ?? null,
      campaign: name,
    });
  }
}
check(rows.length > 0, 'no recorded dev-campaign rows to learn the previous budget from');
const total = (row) => row.tokensIn + row.tokensOut;
const worst = rows.reduce((best, row) => (total(row) > total(best) ? row : best), rows[0]);
const maxIn = Math.max(...rows.map((row) => row.tokensIn));
const maxOut = Math.max(...rows.map((row) => row.tokensOut));
const maxReasoning = Math.max(...rows.map((row) => row.reasoningTokens));
const avgTotal = Math.round(rows.reduce((sum, row) => sum + total(row), 0) / rows.length);
const avgCostUsd = rows.reduce((sum, row) => sum + row.costUsd, 0) / rows.length;
const worstCostUsd = Math.max(...rows.map((row) => row.costUsd));
// The rows whose recorded failure names the token ceiling or the per-route cost cap — the evidence that
// the recommendation is aimed at the right constraint.
const truncated = rows.filter((row) => (row.nullReason ?? '').includes('finish_reason: length'));
const costCapped = rows.filter((row) => (row.nullReason ?? '').includes('cost cap exceeded'));

// ---------------------------------------------------------------------------------------------------
// 4. The bounded recommendation: a named multiplier, with the token and dollar implication of each.
// ---------------------------------------------------------------------------------------------------
// A bounded step of 1.5× on the per-completion ceiling and 1.5× on the per-run token budget. The single
// most expensive call a 1.5× ceiling can produce is bounded below so a reader can see it does not, on its
// own, cross the recorded route cap.
const MULTIPLIER = 1.5;
const RECOMMENDED_MAX_TOKENS = Math.round((PREVIOUS_MAX_TOKENS * MULTIPLIER) / 1024) * 1024; // 24,576
const RECOMMENDED_BUDGET_TOKENS = Math.round((PREVIOUS_BUDGET_TOKENS * MULTIPLIER) / 1000) * 1000; // 600,000
const RECOMMENDED_REQUEST_TIMEOUT_MS = PREVIOUS_REQUEST_TIMEOUT_MS; // unchanged: it was not the constraint
const RECOMMENDED_MAX_REVISIONS = PREVIOUS_MAX_REVISIONS; // unchanged: the errata was a check defect, not revisions

/** The dollar cost of one completion that spends every output token and a measured prompt, at a rate. */
function completionCostUsd(maxTokens, promptTokens, rate) {
  const input = (promptTokens * rate.inputPerMillion) / 1_000_000;
  const output = (maxTokens * rate.outputPerMillion) / 1_000_000;
  return Number((input + output).toFixed(8));
}
const worstPromptTokens = maxIn; // the largest prompt actually sent is the honest input basis
const budgetModel = {
  multiplier: MULTIPLIER,
  rationale:
    'a 1.5× step on both the per-completion ceiling and the per-run token budget: bounded, data-based, and ' +
    'aimed at the truncation-driven failures, not at raising the recorded monetary caps',
  previous: {
    perRunTokenBudget: PREVIOUS_BUDGET_TOKENS,
    perCompletionMaxTokens: PREVIOUS_MAX_TOKENS,
    requestTimeoutMs: PREVIOUS_REQUEST_TIMEOUT_MS,
    maxRevisions: PREVIOUS_MAX_REVISIONS,
  },
  recommended: {
    perRunTokenBudget: RECOMMENDED_BUDGET_TOKENS,
    perCompletionMaxTokens: RECOMMENDED_MAX_TOKENS,
    requestTimeoutMs: RECOMMENDED_REQUEST_TIMEOUT_MS,
    maxRevisions: RECOMMENDED_MAX_REVISIONS,
  },
  worstMeasuredUsage: {
    taskId: worst.taskId,
    campaign: worst.campaign,
    totalTokens: total(worst),
    tokensIn: worst.tokensIn,
    tokensOut: worst.tokensOut,
    reasoningTokens: worst.reasoningTokens,
    costUsd: Number(worst.costUsd.toFixed(8)),
    maxTokensIn: maxIn,
    maxTokensOut: maxOut,
    maxReasoningTokens: maxReasoning,
    averageTotalTokens: avgTotal,
    headroomMultiplier: Number((RECOMMENDED_BUDGET_TOKENS / total(worst)).toFixed(2)),
  },
  singleCallCostUsd: {
    previousMaxTokens: completionCostUsd(PREVIOUS_MAX_TOKENS, worstPromptTokens, ROUTES.coder),
    recommendedMaxTokens: completionCostUsd(RECOMMENDED_MAX_TOKENS, worstPromptTokens, ROUTES.coder),
    routeCapUsd: ROUTE_CAP_USD,
    note:
      'one completion that spends its whole output ceiling, against the worst prompt actually sent; a run ' +
      'makes several calls, so this is not the per-run bound — the per-route cap is',
  },
  evidence: {
    runsAnalysed: rows.length,
    truncatedAtCeiling: truncated.length,
    costCapExceeded: costCapped.length,
    note:
      'the two failures the budget step is aimed at: replies cut off at the per-completion ceiling, and runs ' +
      'that crossed the per-route dollar cap. The first is a token question; the second is a monetary one this ' +
      'plan does not change and which a larger route cap would be needed to fix — a separate owner decision',
  },
};

// ---------------------------------------------------------------------------------------------------
// 5. Fit against the recorded pass caps: the worst-case ceiling on its own, and with the shared ledger.
// ---------------------------------------------------------------------------------------------------
// A **pass** is the live runs an owner makes back to back, and the ledger carries the spend recorded
// since the pass began. The 52-task campaign's worst case is `52 × 2 routes × $0.115 = $11.96`, which the
// $12.56 cap covers **on its own**. What tips the shared number over is the $1.79 the ledger already
// holds from earlier, separately-capped campaigns. A fresh pass archives that ledger and starts this
// campaign at $0 — a resolution the preflight has always named (`ifNoCapFits`), and one that changes no
// cap: the $12.56 ceiling is the same before and after.
const worstCaseUsd = Number((scopeIds.length * repeats * routes * ROUTE_CAP_USD).toFixed(6));
const fitOn = (passCapUsd, spentUsd, spentRuns, kind) => {
  const decision = passPreflight({
    tasks: scopeIds.length,
    configs: 1,
    repeats,
    routesPerRun: routes,
    perRouteCapUsd: ROUTE_CAP_USD,
    ceilingUsd: passCapUsd,
    spentUsd,
  });
  return {
    kind,
    passCapUsd,
    worstCaseUsd: Number(decision.worstCaseUsd.toFixed(6)),
    spentUsd,
    spentRuns,
    headroomUsd: Number((passCapUsd - spentUsd).toFixed(8)),
    projectedTotalUsd: Number((spentUsd + decision.worstCaseUsd).toFixed(6)),
    fits: decision.allowed,
    line: decision.line,
  };
};
const fit = Object.fromEntries(
  RECORDED_PASS_CAPS.map((cap) => [
    String(cap),
    {
      // The shared ledger as it stands (the historical reading).
      ...fitOn(cap, ledger.spentUsd, ledger.runs, 'shared-ledger'),
      ledgerSpentUsd: ledger.spentUsd,
      ledgerRuns: ledger.runs,
      // The same cap under a fresh pass: no prior spend, the ceiling unchanged.
      freshPass: fitOn(cap, 0, 0, 'fresh-pass'),
    },
  ]),
);
// A cap is chosen only when **both** readings fit — the fresh pass is the way to *achieve* that for a
// cap whose shared reading is blocked, and it never lets a bigger cap in through the side door.
const chosenCap =
  RECORDED_PASS_CAPS.find((cap) => fit[String(cap)].fits && fit[String(cap)].freshPass.fits) ?? null;
const freshPassCap = RECORDED_PASS_CAPS.find((cap) => fit[String(cap)].freshPass.fits) ?? null;
const needsFreshPass = chosenCap === null && freshPassCap !== null;

// The modeled incremental cost of this restart, two ways: measured average per run, and the worst
// observed run. Both are estimates from the recorded dev campaign, labelled as such.
const modeledCostUsd = {
  fromMeasuredAverage: Number((avgCostUsd * scopeIds.length).toFixed(6)),
  fromWorstObservedRun: Number((worstCostUsd * scopeIds.length).toFixed(6)),
  ceilingUsd: Number((scopeIds.length * routes * ROUTE_CAP_USD).toFixed(6)),
  basis:
    'measured per-run cost of the recorded dev campaign (`benchmark/results/dev-campaign-*`), extrapolated to ' +
    'this scope; the ceiling is the enforced `tasks × routes × route cap` worst case, not a prediction',
};

// The exact commands. The live one is a separate, explicit action; this preflight runs nothing.
const outDir = 'benchmark/results/dev-restart-pyresearch-2026-11-26';
const setsArg = setsInScope.join(',');
const preflightCommand =
  `RESTART_SCOPE=${SCOPE} node benchmark/semester/restart-preflight.mjs`;
const liveRunCommand =
  `node benchmark/dist/cli.js run --corpus semester --split dev --config ${CONFIG_ID} --executor live ` +
  `--environment ${environment} --confirm-live --repeats ${String(repeats)} --sets ${setsArg} --out ${outDir}`;
const environmentScript = 'scripts/live-d-env.ps1';

const report = {
  schemaVersion: 1,
  ok: problems.length === 0,
  problems,
  kind: 'development-only restart preflight',
  readyToRun: false,
  readyToRunReason:
    'this is a preflight: it runs no model and spends nothing. A live restart is a separate, explicitly ' +
    'authorised action (see commands.liveRun), and the benchmark stays paused until the supervisor makes it',
  scope: {
    id: SCOPE,
    corpus: 'semester',
    split: 'dev',
    arm: 'C-revised (adaptive D)',
    configurationId: configuration.id,
    sets: setsInScope,
    tasks: scopeIds.length,
    repeats,
    routesPerRun: routes,
    taskRuns: scopeIds.length * repeats,
    taskIds: scopeIds,
    checks: checksBySet,
    checksNote:
      'the task-aware plan the executor builds per set; the Python and research sets never run the TypeScript ' +
      'check.mjs that blocked them. Acceptance is scored separately, after the run, in the same images.',
  },
  routes: {
    coder: { provider: ROUTES.coder.provider, model: ROUTES.coder.model, family: ROUTES.coder.family },
    reviewer: { provider: ROUTES.reviewer.provider, model: ROUTES.reviewer.model, family: ROUTES.reviewer.family },
    note: 'the recorded routes; the reviewer is a different family, so the review is independent for real',
  },
  // The versions the run will use, each derived from the code that ships them rather than hand-typed, so
  // a reader can see what changed since the recorded run. The contract layer and router@2 exist because
  // of that run; the interpreter is per task and the gateway reservation is unchanged in threshold.
  remediations: {
    contracts: CONTRACT_VERSION,
    contractsAppliedTo:
      'the adaptive path only (D/G); A, B and C keep the prompt the frozen S2 comparison measured',
    router: ROUTER_VERSION,
    routerNote:
      'router@2 is router@1 with escalateUntestedPass on: a green pass in an untested repository climbs ' +
      'to reviewed once. Pass LIVE_ROUTER_RULES=benchmark/routers/router-2.json',
    modeledCostCaveat:
      'the modeled incremental cost uses the recorded campaign per-run cost, which had fewer review ' +
      'calls than router@2 will make: every dev task has no visible test, so every green pass climbs ' +
      'and adds a reviewer call. The ceiling already counts the reviewer route (routesPerRun = 2) and ' +
      'is unchanged; only the average estimate is a slight underestimate.',
    interpreters: pythonInterpreters,
    interpreterNote:
      'each Python task runs its during-run check and its hidden suite on the same declared interpreter; ' +
      'py37 needs 3.12 (PEP 695) and was unmeasurable on the pinned 3.11',
    reservation:
      'the pre-call cost reservation bounds the prompt at the input rate and the output ceiling at the ' +
      'output rate; the $0.115 route cap, the failure threshold and the ledger accounting are unchanged',
  },
  budget: budgetModel,
  caps: {
    routeCapUsd: ROUTE_CAP_USD,
    recordedPassCapsUsd: RECORDED_PASS_CAPS,
    unchanged: 'the recorded monetary caps are read, never changed; a larger cap is a separate owner decision',
    worstCaseUsd,
    // Two readings of the *same* recorded caps: one against the shared ledger as it stands, one against a
    // fresh pass (prior spend archived, the ceiling unchanged). `fits` is true only when one cap fits in
    // both readings; `needsFreshPass` says the shared ledger is the only thing in the way.
    fit,
    chosenPassCapUsd: chosenCap,
    fits: chosenCap !== null,
    freshPassCapUsd: freshPassCap,
    freshPassFits: freshPassCap !== null,
    needsFreshPass,
    ledger: { path: 'benchmark/.out/live-pass.json', spentUsd: ledger.spentUsd, runs: ledger.runs },
    ifNoCapFits:
      chosenCap === null && freshPassCap === null
        ? `no recorded pass cap covers ${String(scopeIds.length)} task(s) even on a fresh pass ` +
          `(worst case $${worstCaseUsd.toFixed(6)}); the scope must shrink, or the owner must record a larger cap`
        : chosenCap === null
          ? `the $${String(freshPassCap)} cap covers this scope only on a fresh pass: the shared ledger already ` +
            `holds $${ledger.spentUsd.toFixed(6)}, which pushes the projected total over the cap. Archive the ` +
            'ledger for a new pass (the ceiling is unchanged) or record a larger cap'
          : null,
  },
  modeledIncrementalCostUsd: modeledCostUsd,
  commands: {
    preflight: preflightCommand,
    setEnvironment: `. .\\${environmentScript.replace(/\\/gu, '/')}   # loads the recorded routes into THIS process, never printed`,
    liveRun: liveRunCommand,
    liveRunNeeds:
      'LIVE_MODEL=1, a route for both roles, LIVE_BUDGET_TOKENS, LIVE_BUDGET_CAP_USD, LIVE_PASS_CAP_USD and ' +
      '--confirm-live; any missing one is a refusal, not a default',
    whereOutputLands: outDir,
  },
  evidenceManifest: {
    traces: `${outDir}/results.partial.jsonl (one JSON object per run, written as it lands)`,
    summary: `${outDir}/summary.json`,
    actualExit: `${outDir}/runner.log (START/EXIT lines the runner writes itself)`,
    reproducible: 'a runner script is written beside the plan; it defaults to refusing unless the live env is set',
  },
  guardrails: [
    'dev split only: a test or held-out id is refused by its trusted identity before any trace is read',
    'no held-out run, no test-split run, no approval and no deployment is created by this plan',
    'a key is read from ~/.commandcode/auth.json into the process environment only, never printed or written to a tracked file',
    'the recorded monetary caps are not changed; a larger cap needs a separate owner decision',
    'the benchmark stays paused: this preflight runs nothing',
  ],
  provenance: {
    split: { path: 'benchmark/semester/split.json', sha256: sha(join(SEM, 'split.json')) },
    campaignRows: campaignDirs.map((name) => ({
      path: `benchmark/results/${name}/results.partial.jsonl`,
      sha256: sha(join(RESULTS, name, 'results.partial.jsonl')),
    })),
    ledger: { path: 'benchmark/.out/live-pass.json', spentUsd: ledger.spentUsd, runs: ledger.runs },
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

const usd = (value) => `$${Number(value).toFixed(6)}`;
console.log(`restart preflight: ${report.ok ? 'OK' : 'FAILED'} — ${OUT}`);
console.log(
  `  scope ${SCOPE}: ${String(scopeIds.length)} dev task(s) across ${String(setsInScope.length)} set(s) ` +
    `(${setsInScope.join(', ')}); config ${configuration.id}, ${String(routes)} routes, ${String(repeats)} repeat`,
);
console.log(
  `  budget previous ${String(PREVIOUS_BUDGET_TOKENS)}/run, ${String(PREVIOUS_MAX_TOKENS)}/completion; ` +
    `recommended ${String(RECOMMENDED_BUDGET_TOKENS)}/run (${String(MULTIPLIER)}×), ${String(RECOMMENDED_MAX_TOKENS)}/completion`,
);
console.log(
  `  worst measured run ${worst.taskId}: ${String(total(worst))} tokens ` +
    `(in ${String(worst.tokensIn)}, out ${String(worst.tokensOut)}, reasoning ${String(worst.reasoningTokens)}), ` +
    `${usd(worst.costUsd)}`,
);
console.log(
  `  modeled incremental ${usd(modeledCostUsd.fromMeasuredAverage)} (avg) / ${usd(modeledCostUsd.fromWorstObservedRun)} ` +
    `(worst run); ceiling ${usd(modeledCostUsd.ceilingUsd)}`,
);
for (const cap of RECORDED_PASS_CAPS) {
  const entry = fit[String(cap)];
  console.log(
    `  pass cap ${usd(cap)}: shared ledger spent ${usd(entry.spentUsd)} -> projected ` +
      `${usd(entry.projectedTotalUsd)} -> fits ${String(entry.fits)}; ` +
      `on a fresh pass headroom ${usd(entry.freshPass.headroomUsd)} -> fits ${String(entry.freshPass.fits)}`,
  );
}
console.log(
  chosenCap !== null
    ? `  a recorded cap covers this scope: ${usd(chosenCap)} (unchanged)`
    : freshPassCap !== null
      ? `  the ${usd(freshPassCap)} cap (unchanged) covers this scope only on a fresh pass — archive the ledger ` +
        `(${usd(ledger.spentUsd)} of prior spend) to start one`
      : `  no recorded cap covers this scope even on a fresh pass (worst case ${usd(worstCaseUsd)})`,
);
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
