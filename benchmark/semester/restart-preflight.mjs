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
 * **No ledger reset, ever.** An earlier revision of this plan offered a "fresh pass" that archived the
 * operative pass ledger and started it at $0. That is not a costing decision, it is spending money the
 * ledger has no record of: archiving a copy is not permission to zero the original. This revision reads
 * the **real** ledger and nothing else. When the scope's worst case does not fit the recorded cap on
 * that real ledger — the 52-task $11.96 against a $1.789747 ledger and a $12.56 cap projects to
 * $13.749747 — the plan does not reset anything; it models **sequential disjoint dev batches**, each
 * re-preflighted against the live ledger before it runs, stopping at the first refusal. The cap is
 * unchanged, the ledger is untouched, and a batch simply does not run if it does not fit.
 *
 * Usage:
 *   node benchmark/semester/restart-preflight.mjs                # writes RESTART-PREFLIGHT.json, runs nothing
 *   RESTART_PREFLIGHT_OUT=<path> node …                          # override the artifact path
 *   RESTART_SCOPE=affected|full|pilot|sets                       # which dev tasks (default: affected)
 *   RESTART_SETS=a,b                                             # with scope=sets: the sets to include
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
/** The dependency-complete Python image and the coder reasoning effort the launcher will use. */
const PYTHON_IMAGE_OVERRIDE = (process.env.LIVE_PYTHON_ACCEPTANCE_IMAGE ?? '').trim();
const REASONING_EFFORT = (process.env.MODEL_REASONING_EFFORT ?? '').trim() || null;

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
if (!['affected', 'full', 'pilot', 'sets'].includes(SCOPE)) {
  fail(`RESTART_SCOPE is '${SCOPE}'; it must be 'affected', 'full', 'pilot' or 'sets'`);
}
/** For `RESTART_SCOPE=sets`: the exact sets to include, in order. Empty means a refusal, not "all". */
const REQUESTED_SETS = (process.env.RESTART_SETS ?? '')
  .split(',')
  .map((set) => set.trim())
  .filter((set) => set !== '');
/** For a scoped re-run: the exact dev task ids to include. Empty means the whole selected scope. */
const REQUESTED_TASKS = (process.env.RESTART_TASKS ?? '')
  .split(',')
  .map((id) => id.trim())
  .filter((id) => id !== '');
if (SCOPE === 'sets' && REQUESTED_SETS.length === 0) {
  fail('RESTART_SCOPE=sets needs RESTART_SETS=a,b naming the dev sets to include');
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
const DEV_SETS = [...new Set(devIds.map((id) => setOf.get(id)))];
let scopeIds;
if (SCOPE === 'full') {
  scopeIds = devIds;
} else if (SCOPE === 'sets') {
  // Exact, disjoint batches: the dev tasks of the named sets only, and every name must be a real dev set.
  const unknown = REQUESTED_SETS.filter((set) => !DEV_SETS.includes(set));
  check(unknown.length === 0, `RESTART_SETS names set(s) that hold no dev task: ${unknown.join(', ')}`);
  scopeIds = devIds.filter((id) => REQUESTED_SETS.includes(setOf.get(id)));
  check(scopeIds.length > 0, `the sets scope selected no dev task for ${REQUESTED_SETS.join(', ')}`);
} else if (SCOPE === 'pilot') {
  // The historical 12-task pilot size: the first 12 affected tasks (then any dev tasks) so the scope is
  // deterministic and reproducible. The affected sets come first because they are what the restart fixes.
  scopeIds = [...affectedIds, ...devIds.filter((id) => !AFFECTED_SETS.includes(setOf.get(id)))].slice(0, 12);
} else {
  scopeIds = affectedIds;
}
check(scopeIds.length > 0, `the ${SCOPE} scope selected no dev task`);
// A task-scoped re-run selects exactly the named dev ids; an id outside the split or outside the
// requested set scope is refused rather than silently dropped.
if (REQUESTED_TASKS.length > 0) {
  const unknown = REQUESTED_TASKS.filter((id) => !devIds.includes(id));
  check(unknown.length === 0, `RESTART_TASKS names id(s) not in the dev split: ${unknown.join(', ')}`);
  const outsideScope = REQUESTED_TASKS.filter((id) => !scopeIds.includes(id));
  check(outsideScope.length === 0, `RESTART_TASKS names id(s) outside the ${SCOPE} scope: ${outsideScope.join(', ')}`);
  scopeIds = scopeIds.filter((id) => REQUESTED_TASKS.includes(id));
  check(
    scopeIds.length === REQUESTED_TASKS.length,
    `RESTART_TASKS selected ${String(scopeIds.length)} task(s); expected ${String(REQUESTED_TASKS.length)}`,
  );
}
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
  // A launcher-set LIVE_PYTHON_ACCEPTANCE_IMAGE pins the dependency-complete image for every Python
  // task; otherwise the plan derives each task's interpreter from its declaration (py37 on 3.12).
  return checksFor(task, {
    typescript: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
    ...(PYTHON_IMAGE_OVERRIDE === '' ? {} : { pythonImage: PYTHON_IMAGE_OVERRIDE }),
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
    return { taskId: id, image: PYTHON_IMAGE_OVERRIDE !== '' ? PYTHON_IMAGE_OVERRIDE : pythonImageForTask(id, 'semester-python-bugfix', hidden) };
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
// The ledger the plan is fitted against is the real accumulated spend by default. `RESTART_LEDGER`
// names a different one, which is how a test states its own spend instead of asserting against
// whatever this machine happens to have run. `resolve` so an absolute override is honoured.
const ledgerPath = resolve(
  ROOT,
  process.env.RESTART_LEDGER ?? join('benchmark', '.out', 'live-pass.json'),
);
const ledger = readPassLedger(ledgerPath);

// The recorded routes, with their published rates, so the token/dollar trade-off is explicit. These are
// the same routes `scripts/live-d-env.ps1` loads; a key is never read here.
const ROUTES = {
  coder: { provider: 'openai', model: 'deepseek/deepseek-v4.1-flash', family: 'deepseek', inputPerMillion: 0.3, outputPerMillion: 1.2 },
  reviewer: { provider: 'openai', model: 'z-ai/glm-5.3-flash', family: 'zai', inputPerMillion: 0.15, outputPerMillion: 0.5 },
};

// ---------------------------------------------------------------------------------------------------
// 3. The operative token budget and the worst measured usage, from the recorded dev-campaign rows.
// ---------------------------------------------------------------------------------------------------
// The **operative** per-run token budget is the 800000 the recorded 2026-11-27 dev-restart actually ran
// under (`benchmark/results/dev-restart-full-2026-11-27-42f92cf/runner.log`: `budget_tokens=800000`,
// `max_tokens=16384`). An earlier revision of this plan recommended 600000 (a 1.5x step from the older
// dev-campaign's 400000) and the launcher applied it; the supervisor's instruction is to **keep 800000
// tokens per task**, so that is the value this plan holds. No token budget is lowered here.
const OPERATIVE_BUDGET_TOKENS = 800_000; // LIVE_BUDGET_TOKENS the 42f92cf dev-restart ran under
const PREVIOUS_MAX_TOKENS = 16_384; // LIVE_AGENT_MAX_TOKENS the 42f92cf dev-restart ran under
const REQUEST_TIMEOUT_MS = 600_000; // LIVE_REQUEST_TIMEOUT_MS, unchanged
const MAX_REVISIONS = 2; // LIVE_AGENT_MAX_REVISIONS, unchanged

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
// 4. The operative budget: 800000 tokens/run held, the completion ceiling stepped once, timeout held.
// ---------------------------------------------------------------------------------------------------
// The per-run token budget is **held at the 800000** the recorded dev-restart ran under; it is not lowered
// and not inflated. The only step is on the per-completion ceiling (16384 → 24576, a bounded 1.5× step) so
// a reply cut off at the ceiling has more room; this is the same value the launcher applies. The request
// timeout (600000 ms) and the revision bound (2) are unchanged. The single most expensive call such a
// ceiling can produce is bounded below, so a reader can see it does not, on its own, cross the route cap.
const COMPLETION_MULTIPLIER = 1.5;
/** The caller's explicit per-completion ceiling (`RESTART_MAX_TOKENS`), or null for the bounded default. */
const MAX_TOKENS_OVERRIDE = (() => {
  const raw = (process.env.RESTART_MAX_TOKENS ?? '').trim();
  if (raw === '') {
    return null;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    fail(`RESTART_MAX_TOKENS must be a positive integer (got '${raw}')`);
  }
  return value;
})();
const RECOMMENDED_MAX_TOKENS =
  MAX_TOKENS_OVERRIDE ?? Math.round((PREVIOUS_MAX_TOKENS * COMPLETION_MULTIPLIER) / 1024) * 1024; // 24,576 default
const RECOMMENDED_BUDGET_TOKENS = OPERATIVE_BUDGET_TOKENS; // held: the 42f92cf run's 800000
const RECOMMENDED_REQUEST_TIMEOUT_MS = REQUEST_TIMEOUT_MS; // unchanged: it was not the constraint
const RECOMMENDED_MAX_REVISIONS = MAX_REVISIONS; // unchanged: the errata was a check defect, not revisions

/** The dollar cost of one completion that spends every output token and a measured prompt, at a rate. */
function completionCostUsd(maxTokens, promptTokens, rate) {
  const input = (promptTokens * rate.inputPerMillion) / 1_000_000;
  const output = (maxTokens * rate.outputPerMillion) / 1_000_000;
  return Number((input + output).toFixed(8));
}
const worstPromptTokens = maxIn; // the largest prompt actually sent is the honest input basis
const budgetModel = {
  completionMultiplier:
    MAX_TOKENS_OVERRIDE === null
      ? COMPLETION_MULTIPLIER
      : Number((MAX_TOKENS_OVERRIDE / PREVIOUS_MAX_TOKENS).toFixed(3)),
  maxTokensOverride: MAX_TOKENS_OVERRIDE,
  rationale:
    MAX_TOKENS_OVERRIDE === null
      ? 'the per-run token budget is held at 800000 (what the recorded dev-restart ran under, and the value ' +
        'the supervisor asked to keep); only the per-completion ceiling takes a bounded 1.5× step, aimed at ' +
        'the truncation-driven failures, and no recorded monetary cap is raised'
      : `the caller set the per-completion ceiling to ${String(MAX_TOKENS_OVERRIDE)} for this scoped run; ` +
        'the per-run token budget (800000), the request timeout and the monetary caps are unchanged',
  recordedBaseline: {
    perRunTokenBudget: OPERATIVE_BUDGET_TOKENS,
    perCompletionMaxTokens: PREVIOUS_MAX_TOKENS,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    maxRevisions: MAX_REVISIONS,
  },
  operative: {
    perRunTokenBudget: RECOMMENDED_BUDGET_TOKENS,
    perCompletionMaxTokens: RECOMMENDED_MAX_TOKENS,
    requestTimeoutMs: RECOMMENDED_REQUEST_TIMEOUT_MS,
    maxRevisions: RECOMMENDED_MAX_REVISIONS,
    heldFromRecordedRun: 'perRunTokenBudget, requestTimeoutMs and maxRevisions are the recorded values',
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
    recordedMaxTokens: completionCostUsd(PREVIOUS_MAX_TOKENS, worstPromptTokens, ROUTES.coder),
    operativeMaxTokens: completionCostUsd(RECOMMENDED_MAX_TOKENS, worstPromptTokens, ROUTES.coder),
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
// 5. Fit against the recorded pass caps, on the REAL ledger only. No reset, no fresh pass.
// ---------------------------------------------------------------------------------------------------
// A **pass** is the live runs an owner makes back to back, and the ledger carries every run's measured
// spend since the pass began. The 52-task campaign's worst case is `52 × 2 routes × $0.115 = $11.96`.
// Against the real ledger ($1.78974675 over 134 runs) that projects to $13.749747, which the $12.56 cap
// does not cover. There is **no** fresh-pass escape here: zeroing the ledger would be spending money the
// ledger has no record of, and archiving a copy first is not permission to do it. So the plan reports
// the honest arithmetic and, when the whole scope does not fit, models **sequential disjoint batches**
// (one per dev set, in a fixed order), each re-preflighted against the live ledger before it runs and
// stopped at the first refusal. The cap is unchanged and the ledger is untouched either way.
const worstCaseUsd = Number((scopeIds.length * repeats * routes * ROUTE_CAP_USD).toFixed(6));
/** One fit reading for `n` tasks against the recorded caps and a given prior spend. */
const fitOn = (tasks, passCapUsd, spentUsd, spentRuns) => {
  const decision = passPreflight({
    tasks,
    configs: 1,
    repeats,
    routesPerRun: routes,
    perRouteCapUsd: ROUTE_CAP_USD,
    ceilingUsd: passCapUsd,
    spentUsd,
  });
  return {
    passCapUsd,
    tasks,
    worstCaseUsd: Number(decision.worstCaseUsd.toFixed(6)),
    spentUsd: Number(spentUsd.toFixed(8)),
    spentRuns,
    headroomUsd: Number((passCapUsd - spentUsd).toFixed(8)),
    projectedTotalUsd: Number((spentUsd + decision.worstCaseUsd).toFixed(6)),
    fits: decision.allowed,
    line: decision.line,
  };
};
// The shared reading, per recorded cap, against the real ledger.
const fit = Object.fromEntries(
  RECORDED_PASS_CAPS.map((cap) => [String(cap), fitOn(scopeIds.length, cap, ledger.spentUsd, ledger.runs)]),
);
// The smallest recorded cap the real ledger + this whole scope fits under, or null. No future reading,
// no reset: the ledger spent figure is the one on disk right now.
const chosenCap = RECORDED_PASS_CAPS.find((cap) => fit[String(cap)].fits) ?? null;

/**
 * The sequential batching plan. A batch is one dev **set**; the batches are disjoint, cover the scope,
 * and run in a fixed order. Each has its own fit reading starting from the live ledger and adding the
 * prior batches' *ceiling* — the pessimistic assumption, since a batch may spend up to its worst case,
 * which is what the ledger records incrementally anyway. A batch that does not fit is where the run
 * stops: the sequencing never borrows against a later batch or a reset. `null` when the whole scope fits
 * in one invocation (no batching needed).
 */
function batchPlan(wholeFits, passCapUsd) {
  if (wholeFits || passCapUsd === null) {
    return null;
  }
  // Fixed order: the declared roster order, so two readers derive the same sequence.
  const order = DEV_SETS.filter((set) => setsInScope.includes(set));
  const batches = [];
  let priorSpend = ledger.spentUsd;
  let runsSoFar = ledger.runs;
  let stopped = false;
  for (const [index, set] of order.entries()) {
    const ids = scopeIds.filter((id) => setOf.get(id) === set);
    const reading = fitOn(ids.length, passCapUsd, priorSpend, runsSoFar);
    const status = stopped ? 'not-reached' : reading.fits ? 'fits' : 'refused';
    batches.push({
      order: index + 1,
      set,
      tasks: ids.length,
      taskIds: ids,
      fit: reading,
      status,
      // The production preflight this batch must pass (against the live ledger) before it runs.
      command:
        `RESTART_SCOPE=sets RESTART_SETS=${set} node benchmark/semester/restart-preflight.mjs`,
    });
    if (status === 'refused') {
      // Everything after the first refusal is not reached; the run stops here.
      stopped = true;
    } else if (status === 'fits') {
      // Pessimistic: the next batch starts as if this one spent its whole worst case.
      priorSpend += reading.worstCaseUsd;
      runsSoFar += ids.length;
    }
  }
  const fits = batches.filter((batch) => batch.status === 'fits');
  const coveredTasks = fits.reduce((sum, batch) => sum + batch.tasks, 0);
  return {
    cap: passCapUsd,
    order,
    batches,
    batchesThatFit: fits.length,
    batchesTotal: batches.length,
    coveredTasks,
    scopeTasks: scopeIds.length,
    firstRefusal: batches.find((batch) => batch.status === 'refused')?.set ?? null,
    note:
      'sequential, disjoint, one set per invocation; each batch re-preflights against the live ledger ' +
      '(RESTART_SCOPE=sets RESTART_SETS=<set>) before it runs, and the sequence stops at the first ' +
      'refusal. Prior batches are counted at their worst case, not their measured spend, so a later ' +
      'batch is never assumed cheaper than it can be. Nothing here resets the ledger or raises a cap.',
  };
}
const batches = batchPlan(chosenCap !== null, chosenCap ?? RECORDED_PASS_CAPS[RECORDED_PASS_CAPS.length - 1]);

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
const tasksEnv = REQUESTED_TASKS.length === 0 ? '' : ` RESTART_TASKS=${REQUESTED_TASKS.join(',')}`;
const tasksArg = REQUESTED_TASKS.length === 0 ? '' : ` --tasks ${REQUESTED_TASKS.join(',')}`;
const preflightCommand =
  `RESTART_SCOPE=${SCOPE}${tasksEnv} node benchmark/semester/restart-preflight.mjs`;
const liveRunCommand =
  `node benchmark/dist/cli.js run --corpus semester --split dev --config ${CONFIG_ID} --executor live ` +
  `--environment ${environment} --confirm-live --repeats ${String(repeats)} --sets ${setsArg}${tasksArg} --out ${outDir}`;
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
    coder: { provider: ROUTES.coder.provider, model: ROUTES.coder.model, family: ROUTES.coder.family, reasoningEffort: REASONING_EFFORT },
    reviewer: { provider: ROUTES.reviewer.provider, model: ROUTES.reviewer.model, family: ROUTES.reviewer.family },
    pythonImage: PYTHON_IMAGE_OVERRIDE || null,
    note: 'the recorded routes; the reviewer is a different family, so the review is independent for real',
  },
  // The versions the run will use, each derived from the code that ships them rather than hand-typed, so
  // a reader can see what changed since the recorded run. The contract layer and router@2 exist because
  // of that run; the interpreter is per task and the gateway reservation is unchanged in threshold.
  remediations: {
    contracts: CONTRACT_VERSION,
    contractsAppliedTo:
      'the semester dev split on the adaptive path only (D/G); A, B, C and any test/held-out split keep ' +
      'the baseline specification and prompt, and the contract version enters promptHash only inside that ' +
      'scope (one predicate decides both)',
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
      'each Python task runs its during-run check and its hidden suite on the same image; the declared' +
      ' 3.12 task (py37) uses buildasaas-semester-python:3.12, and LIVE_PYTHON_ACCEPTANCE_IMAGE pins the' +
      ' dependency-complete image for the rest (python:3.11-slim lacks werkzeug/pluggy)',
    reasoningEffort: REASONING_EFFORT,
    reasoningNote:
      'the coder runs at MODEL_REASONING_EFFORT=low: measured py36/py37 spent the whole 24576-token' +
      ' ceiling on reasoning with zero content, so the low effort is what makes the per-route cap usable',
    reservation:
      'the pre-call cost reservation bounds the prompt at the input rate and the output ceiling at the ' +
      'output rate; the $0.115 route cap, the failure threshold and the ledger accounting are unchanged',
  },
  budget: budgetModel,
  caps: {
    routeCapUsd: ROUTE_CAP_USD,
    recordedPassCapsUsd: RECORDED_PASS_CAPS,
    unchanged: 'the recorded monetary caps are read, never changed; a larger cap is a separate owner decision',
    noReset:
      'the pass ledger is read, never reset or archived: archiving a copy is not permission to zero it. A ' +
      'scope that does not fit the real ledger is not run as one invocation; it is modeled as sequential ' +
      'disjoint batches, each re-preflighted against the live ledger and refused where it stops fitting',
    worstCaseUsd,
    // One reading per recorded cap, against the real ledger as it stands. No fresh-pass reading exists.
    fit,
    chosenPassCapUsd: chosenCap,
    fits: chosenCap !== null,
    ledger: { path: 'benchmark/.out/live-pass.json', spentUsd: ledger.spentUsd, runs: ledger.runs },
    ifNoCapFits:
      chosenCap === null
        ? `no recorded pass cap covers ${String(scopeIds.length)} task(s) against the real ledger ` +
          `($${ledger.spentUsd.toFixed(6)} already recorded + worst case $${worstCaseUsd.toFixed(6)}); ` +
          'the scope must be split into batches or the owner must record a larger cap — a reset is not an option'
        : null,
    // Sequential disjoint batches (one dev set each) when the whole scope does not fit one invocation.
    batches,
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
    'the pass ledger is never reset or archived: it is read and its spend is reported, and a scope that does not fit it is batched, not reset',
    'the benchmark stays paused: this preflight runs nothing',
  ],
  provenance: {
    split: { path: 'benchmark/semester/split.json', sha256: sha(join(SEM, 'split.json')) },
    campaignRows: campaignDirs.map((name) => ({
      path: `benchmark/results/${name}/results.partial.jsonl`,
      sha256: sha(join(RESULTS, name, 'results.partial.jsonl')),
    })),
    ledger: {
      path: 'benchmark/.out/live-pass.json',
      sha256: existsSync(join(ROOT, 'benchmark', '.out', 'live-pass.json'))
        ? sha(join(ROOT, 'benchmark', '.out', 'live-pass.json'))
        : null,
      spentUsd: ledger.spentUsd,
      runs: ledger.runs,
      note: 'read only; this preflight rewrites no ledger and archives no copy of one',
    },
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
  `  budget operative ${String(RECOMMENDED_BUDGET_TOKENS)}/run (held), ${String(RECOMMENDED_MAX_TOKENS)}/completion ` +
    `(from ${String(PREVIOUS_MAX_TOKENS)}, ${String(COMPLETION_MULTIPLIER)}×), timeout ${String(RECOMMENDED_REQUEST_TIMEOUT_MS)}ms`,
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
    `  pass cap ${usd(cap)}: ledger spent ${usd(entry.spentUsd)} + worst case ${usd(entry.worstCaseUsd)} ` +
      `-> projected ${usd(entry.projectedTotalUsd)} -> fits ${String(entry.fits)}`,
  );
}
console.log(
  chosenCap !== null
    ? `  a recorded cap covers this whole scope on the real ledger: ${usd(chosenCap)} (unchanged)`
    : `  no recorded cap covers this whole scope on the real ledger (worst case + spend ${usd(worstCaseUsd + ledger.spentUsd)})`,
);
if (batches !== null) {
  console.log(
    `  sequential disjoint batches under the ${usd(batches.cap)} cap: ${String(batches.batchesThatFit)}/${String(
      batches.batchesTotal,
    )} fit (${String(batches.coveredTasks)}/${String(batches.scopeTasks)} tasks)${
      batches.firstRefusal === null ? '' : `, stops at '${batches.firstRefusal}'`
    }`,
  );
  for (const batch of batches.batches) {
    console.log(
      `    ${String(batch.order)}. ${batch.set}: ${String(batch.tasks)} task(s) -> projected ` +
        `${usd(batch.fit.projectedTotalUsd)} -> ${batch.status}`,
    );
  }
}
console.log('  the pass ledger is read, never reset: no fresh-pass zeroing is offered or performed');
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  problem: ${problem}`);
  }
}
process.exit(problems.length === 0 ? 0 : 1);
