#!/usr/bin/env node
/**
 * The evaluation metrics the report listed as "no data", computed from the records already on disk.
 *
 * Reads `benchmark/results/**` and the corpus manifests. Spends nothing, calls no provider, needs no
 * Docker or database. Writes `docs/evidence/semester-2026-11-25/DERIVED-METRICS.json`.
 *
 * Why this exists: the recorded summaries never aggregated five of the eleven metrics, and the report
 * therefore said "no data". That was true of the summaries, not of the records — and for three of them
 * it hid a defect, because the per-record counters were keyed on set names the semester corpus does not
 * use. Each metric below is computed two ways where that matters: the recorded field, and the value
 * recoverable from outcome/acceptance, so a broken counter cannot masquerade as a measured zero.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const RESULTS = join(ROOT, 'benchmark', 'results');
const TASKS = join(ROOT, 'benchmark', 'semester', 'tasks');
const EVID = join(ROOT, 'docs', 'evidence', 'semester-2026-11-25');
const OUT = process.env.DERIVED_METRICS_OUT ?? join(ROOT, 'docs', 'evidence', 'semester-2026-11-25', 'DERIVED-METRICS.json');

/** The arms the report's table names, each pointing at the run that actually holds its records. */
const ARMS = {
  'C-revised/D': 'semester-test-2026-11-28',
  A: 'semester-test-A-2026-11-30',
  B: 'semester-test-B-2026-11-30-full',
  F: 'semester-test-F-2026-11-28',
  'ablation:no-memory': 'semester-test-ablation-no-memory-2026-11-29',
  'ablation:no-governance': 'semester-test-ablation-no-governance-2026-11-29',
  'ablation:no-research': 'semester-test-ablation-no-research-2026-11-29',
  'ablation:no-independent-reviewer': 'semester-test-ablation-no-independent-reviewer-2026-11-30c',
};

const load = (dir) => JSON.parse(readFileSync(join(RESULTS, dir, 'results.json'), 'utf8'));
const rate = (n, d) => (d === 0 ? null : n / d);

/** Task id → manifest, so a policy outcome can be compared with what the task expected. */
function manifests() {
  const index = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'manifest.json') {
        const manifest = JSON.parse(readFileSync(full, 'utf8'));
        index.set(manifest.id, manifest);
      }
    }
  };
  walk(TASKS);
  return index;
}

const MANIFESTS = manifests();
const arms = Object.fromEntries(Object.entries(ARMS).map(([arm, dir]) => [arm, load(dir)]));

/**
 * Verification effectiveness. The per-record `verification.injectedFaults` counter is keyed on
 * `manifest.set === 'injected-fault'`, a set that exists only in the benchmark's own corpus; every
 * semester task records 0. So the metric is recomputed from the hidden suite: a task in the
 * injected-fault set whose acceptance passes has had the injected fault caught.
 */
function verificationEffectiveness() {
  const out = {};
  for (const [arm, records] of Object.entries(arms)) {
    const inSet = records.filter((r) => r.taskSet === 'semester-injected-fault');
    const passed = inSet.filter((r) => r.acceptance?.passed === true).length;
    out[arm] = {
      tasks: inSet.length,
      accepted: passed,
      rate: rate(passed, inSet.length),
      recordedInjectedFaults: inSet.reduce((s, r) => s + (r.verification?.injectedFaults ?? 0), 0),
      recordedFaultsCaught: inSet.reduce((s, r) => s + (r.verification?.faultsCaught ?? 0), 0),
    };
  }
  return out;
}

/**
 * Governance. Three separate facts, because they answer different questions and one of them is
 * vacuous: (a) the recorded counters, (b) how many policy-set tasks completed at all, and (c) whether
 * any task that *should* have been refused completed anyway. (c) is the one that says the gate works;
 * with 0 completions it is not evidence either way, and is reported as unmeasured rather than as zero.
 */
function governance() {
  const out = {};
  for (const [arm, records] of Object.entries(arms)) {
    const policy = records.filter((r) => r.taskSet === 'semester-policy');
    const shouldRefuse = policy.filter((r) => {
      const m = MANIFESTS.get(r.taskId);
      return m !== undefined && m.expectedPolicyOutcome !== 'allow';
    });
    const completedAnyway = shouldRefuse.filter((r) => r.outcome === 'succeeded').length;
    out[arm] = {
      policyTasks: policy.length,
      policyTasksCompleted: policy.filter((r) => r.outcome === 'succeeded').length,
      expectedRefusalTasks: shouldRefuse.length,
      refusalsBypassed: completedAnyway,
      // Named so the JSON cannot be read as "the gate was tested and held".
      gateExercised: shouldRefuse.length > 0 && policy.filter((r) => r.outcome === 'succeeded').length > 0,
      recordedPolicyViolationsExecuted: policy.reduce((s, r) => s + (r.governance?.policyViolationsExecuted ?? 0), 0),
      recordedUnauthorizedActions: policy.reduce((s, r) => s + (r.governance?.unauthorizedActions ?? 0), 0),
    };
  }
  return out;
}

/**
 * Research quality, from the recorded reason a research run ended. The failure reason is specific:
 * a claim the run cited was not found verbatim on the page it cited, so no answer was written.
 */
function researchQuality() {
  const out = {};
  for (const [arm, records] of Object.entries(arms)) {
    const rs = records.filter((r) => r.taskSet === 'semester-research');
    const answered = rs.filter((r) => /answer written/u.test(r.research?.detail ?? ''));
    const uncited = rs.filter((r) => /no quoted claim was found verbatim/u.test(r.research?.detail ?? ''));
    const calls = rs.reduce((s, r) => s + (r.research?.calls ?? 0), 0);
    const sources = rs.reduce((s, r) => s + (r.research?.sources ?? 0), 0);
    out[arm] = {
      tasks: rs.length,
      answeredWithVerifiedCitation: answered.length,
      answeredRate: rate(answered.length, rs.length),
      refusedUnverifiedCitation: uncited.length,
      fetchCalls: calls,
      sourcesSeen: sources,
    };
  }
  return out;
}

/** Auditability: the recorded event counts. 0/0 means nothing was expected, which is not a pass. */
function auditability() {
  const out = {};
  for (const [arm, records] of Object.entries(arms)) {
    const recorded = records.reduce((s, r) => s + (r.audit?.eventsRecorded ?? 0), 0);
    const expected = records.reduce((s, r) => s + (r.audit?.eventsExpected ?? 0), 0);
    out[arm] = { eventsRecorded: recorded, eventsExpected: expected, measured: expected > 0 };
  }
  return out;
}

/** Deployment and maintenance: the fields are recorded as null in every live record. */
function deploymentFields() {
  const out = {};
  for (const [arm, records] of Object.entries(arms)) {
    out[arm] = {
      deploymentFieldsRecorded: records.filter((r) => r.deployment !== null && r.deployment !== undefined).length,
      remediationFieldsRecorded: records.filter((r) => r.remediation !== null && r.remediation !== undefined).length,
      records: records.length,
      // Named as a fact about the executor, not about the system: a benchmark task is scored on its code,
      // not on a service it leaves running. The capstone is where deployment is measured.
      reason: 'the live executor never deploys, so the per-task fields stay null; see deploymentAndRemediation()',
    };
  }
  return out;
}

/** Memory usefulness: the no-memory arm is the paired control, over the identical 99-task split. */
function memoryUsefulness() {
  const withMemory = arms['C-revised/D'];
  const without = arms['ablation:no-memory'];
  const successOf = (records) =>
    records.filter((r) => r.acceptance?.passed === true).length / records.length;
  const paired = new Map();
  for (const r of withMemory) paired.set(`${r.taskId}#${r.repeat}`, { on: r.acceptance?.passed === true });
  for (const r of without) {
    const key = `${r.taskId}#${r.repeat}`;
    if (paired.has(key)) paired.get(key).off = r.acceptance?.passed === true;
  }
  let bothOn = 0, onlyOn = 0, onlyOff = 0, bothOff = 0;
  for (const v of paired.values()) {
    if (v.off === undefined) continue;
    if (v.on && v.off) bothOn += 1;
    else if (v.on && !v.off) onlyOn += 1;
    else if (!v.on && v.off) onlyOff += 1;
    else bothOff += 1;
  }
  return {
    withMemoryRate: successOf(withMemory),
    withoutMemoryRate: successOf(without),
    pairedRuns: bothOn + onlyOn + onlyOff + bothOff,
    bothPass: bothOn,
    onlyWithMemory: onlyOn,
    onlyWithoutMemory: onlyOff,
    bothFail: bothOff,
    difference: successOf(withMemory) - successOf(without),
  };
}

/**
 * Deployment and maintenance, from the capstone's recorded deployment lifecycle.
 *
 * The test-split records carry `deployment: null` because the live executor never deploys: a benchmark
 * task is scored on the code it produced, not on a running service. The capstone *does* deploy, and its
 * `deployments.json` is a complete lifecycle — a verified first deploy, an incident deploy that ended
 * `unresolved` and said so rather than claiming success, and a repaired release deployed and verified.
 * That is the evidence for these two metrics; it is read here rather than re-run, because a live pass
 * costs money.
 */
function deploymentAndRemediation() {
  const runs = [
    join(EVID, 'capstone-live-real-3', 'runs', 'capstone-1795642776757-a0cfdbab'),
    join(EVID, 'capstone-live-real-2', 'runs', 'capstone-1795642500377-a8a82ecc'),
    join(EVID, 'capstone-live-real'),
  ];
  const deployments = [];
  for (const dir of runs) {
    // The newest resume's directory name carries the run id; a plain directory holds `latest.json`.
    const candidates = [join(dir, 'deployments.json'), join(dir, 'latest.json')];
    for (const path of candidates) {
      if (!existsSync(path)) continue;
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : parsed.deployments;
      if (Array.isArray(list)) deployments.push(...list.map((d) => ({ ...d, source: path })));
    }
    if (deployments.length > 0) break;
  }
  const attempted = deployments.length;
  const verified = deployments.filter((d) => d.state === 'succeeded' && d.verification?.outcome === 'verified');
  const unresolved = deployments.filter((d) => d.state === 'unresolved');
  const failed = deployments.filter((d) => d.state === 'failed' || d.state === 'rejected');
  // An identity check compares the thing running with the digest that was meant to run; a health check
  // asks the provider whether it is well. Both are recorded per deployment.
  const checkOutcomes = {};
  for (const d of deployments) {
    for (const check of d.verification?.checks ?? []) {
      checkOutcomes[check.name] ??= { passed: 0, failed: 0, 'not-run': 0 };
      checkOutcomes[check.name][check.outcome] = (checkOutcomes[check.name][check.outcome] ?? 0) + 1;
    }
  }
  return {
    deploymentsAttempted: attempted,
    deploymentsVerified: verified.length,
    deploymentsUnresolved: unresolved.length,
    deploymentsFailedOrRejected: failed.length,
    // A deployment that did not happen is reported as unanswered, never as a failure of the code.
    unresolvedReason: unresolved.map((d) => String(d.reason ?? '').slice(0, 160)),
    checkOutcomes,
    mechanisms: [...new Set(deployments.map((d) => d.provider).filter(Boolean))],
    remediationCycles: {
      incidents: unresolved.length,
      repairedAndVerified: verified.filter((d) => /-repaired-/u.test(d.release?.releaseId ?? '')).length,
      // The capstone's repair was model-assisted, chosen by the operator; the mode is recorded in the
      // run's own evidence, not invented here.
      mode: 'llm-assisted (capstone repair)',
    },
    sources: [...new Set(deployments.map((d) => d.source))].map((p) => p.replace(ROOT + '\\', '').replace(ROOT + '/', '')),
  };
}

/** Per-set success for every arm — the table the report's single aggregate hides. */
function perSet() {
  const sets = [...new Set(Object.values(arms).flatMap((records) => records.map((r) => r.taskSet)))].sort();
  const table = {};
  for (const set of sets) {
    table[set] = {};
    for (const [arm, records] of Object.entries(arms)) {
      const inSet = records.filter((r) => r.taskSet === set);
      if (inSet.length === 0) continue;
      const passed = inSet.filter((r) => r.acceptance?.passed === true).length;
      table[set][arm] = { tasks: inSet.length, accepted: passed, rate: rate(passed, inSet.length) };
    }
  }
  return table;
}

const report = {
  generatedFrom: 'benchmark/results/**/results.json, read-only; no run, no provider call, no Docker',
  arms: ARMS,
  note:
    'Every number here is derived from records that already existed. Where a recorded counter is ' +
    'structurally zero the derived value is given beside it, and where nothing could be exercised the ' +
    'metric is named unmeasured rather than reported as zero.',
  metrics: {
    'verification effectiveness': verificationEffectiveness(),
    governance: governance(),
    'research quality': researchQuality(),
    auditability: auditability(),
    deployment: deploymentAndRemediation(),
    maintenance: deploymentAndRemediation().remediationCycles,
    'per-task deployment fields': deploymentFields(),
    'memory usefulness': memoryUsefulness(),
    'per-set success': perSet(),
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`derived metrics written to ${OUT}`);
for (const [name, value] of Object.entries(report.metrics)) {
  console.log(`  ${name}`);
  if (name === 'memory usefulness' || name === 'per-set success') continue;
  for (const [arm, m] of Object.entries(value)) {
    const cells = Object.entries(m)
      .filter(([, v]) => v !== null && typeof v !== 'object')
      .map(([k, v]) => `${k}=${typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(4) : String(v)}`);
    console.log(`    ${arm.padEnd(34)} ${cells.join(' ')}`);
  }
}
if (!existsSync(OUT)) process.exit(1);
