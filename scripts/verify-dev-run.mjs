#!/usr/bin/env node
/**
 * Re-derive a dev-split run's headline figures from its committed records and check each per-run
 * claim, so a reviewer can reproduce them without trusting prose. It fails (exit 1) when a record
 * disagrees with the stated expectation.
 *
 * Usage: node scripts/verify-dev-run.mjs <resultsDir> <expectedSucceeded> <expectedCostUsd> [expectedTokens]
 *
 * Unlike verify-a-dev-run.mjs (which pins A's exact numbers), this is parameterised for the later
 * arms: the expected success count and cost are stated on the command line, so a run that came out
 * worse than another is verified as *what it was*, never adjusted to look better.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? '');
const expectedSucceeded = Number(process.argv[3]);
const expectedCost = Number(process.argv[4]);
const expectedTokens = process.argv[5] === undefined ? undefined : Number(process.argv[5]);
if (dir === '' || !Number.isFinite(expectedSucceeded) || !Number.isFinite(expectedCost)) {
  console.error(
    'usage: node scripts/verify-dev-run.mjs <resultsDir> <expectedSucceeded> <expectedCostUsd> [expectedTokens]',
  );
  process.exit(2);
}

const records = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));
const problems = [];
const fail = (message) => problems.push(message);

if (!Array.isArray(records) || records.length === 0) {
  fail('results.json is not a non-empty array of records');
}

let succeeded = 0;
let cost = 0;
let tokens = 0;
let wall = 0;
const rows = [];
for (const record of records) {
  if (record.executor !== 'live') fail(`${record.taskId}: executor is ${record.executor}, not live`);
  if (record.outcome === 'succeeded' && record.acceptance?.passed === true && record.acceptance?.skipped === false) {
    succeeded += 1;
  }
  if (record.acceptance?.skipped !== false) fail(`${record.taskId}: acceptance was skipped`);
  const transcript = join(
    dir,
    'evidence',
    `${record.taskId}__${record.configuration}__${record.repeat}`,
    'transcript.jsonl',
  );
  if (!existsSync(transcript) || statSync(transcript).size === 0) {
    fail(`${record.taskId}: evidence transcript missing or empty`);
  }
  const recordTokens = (record.efficiency?.tokensIn ?? 0) + (record.efficiency?.tokensOut ?? 0);
  cost += record.efficiency?.costUsd ?? 0;
  tokens += recordTokens;
  wall += record.efficiency?.wallClockMs ?? 0;
  rows.push({
    task: record.taskId,
    set: record.taskSet,
    outcome: record.outcome,
    acceptance: record.acceptance?.passed ? 'passed' : 'FAILED',
    costUsd: (record.efficiency?.costUsd ?? 0).toFixed(6),
    tokens: recordTokens,
    detail: String(record.acceptance?.detail ?? '').split('\n')[0].slice(0, 70),
  });
}

const taskSuccess = records.length === 0 ? 0 : succeeded / records.length;
console.log(`dev run verification — ${dir}`);
console.log(`records: ${records.length}`);
console.log('task | set | outcome | hidden acceptance | cost | tokens | suite line');
for (const row of rows) {
  console.log(
    `${row.task} | ${row.set} | ${row.outcome} | ${row.acceptance} | $${row.costUsd} | ${row.tokens} | ${row.detail}`,
  );
}
console.log('---');
console.log(`succeeded: ${succeeded}/${records.length}  taskSuccess: ${taskSuccess.toFixed(4)}`);
console.log(`costUsd: $${cost.toFixed(6)}  tokens: ${tokens}  wallClockMs: ${wall}`);

if (succeeded !== expectedSucceeded) fail(`succeeded is ${succeeded}, expected ${expectedSucceeded}`);
if (Math.abs(cost - expectedCost) > 1e-6) fail(`cost is $${cost.toFixed(6)}, expected $${expectedCost.toFixed(6)}`);
if (expectedTokens !== undefined && tokens !== expectedTokens) {
  fail(`tokens is ${tokens}, expected ${expectedTokens}`);
}

if (problems.length > 0) {
  console.error('VERIFICATION FAILED:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  'VERIFICATION OK — every record is a live run with a transcript; the stated expectations match.',
);
