#!/usr/bin/env node
/**
 * Re-score a recorded run with the current scoring rules, without re-running anything.
 *
 * `applyScore(record, verdict)` takes the hidden suite's verdict as an **input**, and that verdict is
 * recorded on every row (`acceptance.passed` / `skipped` / `detail`). So the scoring step can be
 * replayed faithfully from the record: no model is called, no container is built, no task is executed.
 * That is what this does, and it is how the corrected injected-fault counters reach the records
 * without a paid pass.
 *
 * It writes to a NEW directory and never modifies an existing one: a recorded result is evidence, and
 * replacing it in place would destroy the provenance of what was actually produced.
 *
 * Usage: node benchmark/semester/rescore-records.mjs <results.json> <out.json>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const [, , input, output] = process.argv;
if (input === undefined || output === undefined) {
  console.error('usage: rescore-records.mjs <results.json> <out.json>');
  process.exit(1);
}
if (resolve(input) === resolve(output)) {
  console.error('refused: the output would overwrite the recorded result');
  process.exit(1);
}

const { applyScore } = await import('../dist/runner.js');

const records = JSON.parse(readFileSync(input, 'utf8'));
if (!Array.isArray(records)) {
  console.error('refused: the input is not a results array');
  process.exit(1);
}

let changed = 0;
const rescored = records.map((record) => {
  const acceptance = record.acceptance;
  if (acceptance === null || acceptance === undefined || typeof acceptance.passed !== 'boolean') {
    // Nothing to replay: a row with no recorded verdict stays exactly as it is.
    return record;
  }
  const score = {
    passed: acceptance.passed,
    skipped: acceptance.skipped === true,
    detail: typeof acceptance.detail === 'string' ? acceptance.detail : '',
  };
  const next = applyScore(record, score);
  if (JSON.stringify(next.verification) !== JSON.stringify(record.verification)) changed += 1;
  return next;
});

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(rescored, null, 2)}\n`, 'utf8');

const faults = rescored.reduce((s, r) => s + (r.verification?.injectedFaults ?? 0), 0);
const caught = rescored.reduce((s, r) => s + (r.verification?.faultsCaught ?? 0), 0);
console.log(
  `rescored ${String(rescored.length)} record(s) from the recorded suite verdict — ` +
    `${String(changed)} had a verification field change; injectedFaults ${String(faults)}, faultsCaught ${String(caught)}`,
);
console.log(`written to ${output}`);
console.log('no model call, no container, no task executed: the verdict was already on disk');
