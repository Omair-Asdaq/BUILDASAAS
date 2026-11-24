#!/usr/bin/env node
/**
 * Re-derive the first protocol run's headline figures from the committed records and check each
 * per-run claim. This is evidence a reviewer can reproduce without trusting prose: it fails (exit 1)
 * if any record disagrees with what the report says.
 *
 * Usage: node scripts/verify-a-dev-run.mjs [resultsDir]
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? 'benchmark/results/a-dev-2026-11-23');
const records = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));

const problems = [];
const fail = (message) => problems.push(message);

if (!Array.isArray(records) || records.length !== 12) {
  fail(`expected 12 records, found ${Array.isArray(records) ? records.length : 'not an array'}`);
}

let succeeded = 0;
let cost = 0;
let tokens = 0;
let wall = 0;
const rows = [];
for (const record of records) {
  const ok =
    record.executor === 'live' &&
    record.outcome === 'succeeded' &&
    record.acceptance?.passed === true &&
    record.acceptance?.skipped === false;
  if (ok) succeeded += 1;
  if (record.executor !== 'live') fail(`${record.taskId}: executor is ${record.executor}, not live`);
  if (record.outcome !== 'succeeded') fail(`${record.taskId}: outcome ${record.outcome}`);
  if (record.acceptance?.passed !== true) fail(`${record.taskId}: hidden acceptance did not pass`);
  if (record.acceptance?.skipped !== false) fail(`${record.taskId}: acceptance was skipped`);
  const transcript = join(dir, 'evidence', `${record.taskId}__${record.configuration}__${record.repeat}`, 'transcript.jsonl');
  if (!existsSync(transcript) || statSync(transcript).size === 0) {
    fail(`${record.taskId}: evidence transcript missing or empty`);
  }
  cost += record.efficiency?.costUsd ?? 0;
  tokens += (record.efficiency?.tokensIn ?? 0) + (record.efficiency?.tokensOut ?? 0);
  wall += record.efficiency?.wallClockMs ?? 0;
  rows.push({
    task: record.taskId,
    outcome: record.outcome,
    acceptance: record.acceptance?.passed ? 'passed' : 'FAILED',
    costUsd: (record.efficiency?.costUsd ?? 0).toFixed(6),
    tokens: (record.efficiency?.tokensIn ?? 0) + (record.efficiency?.tokensOut ?? 0),
    detail: String(record.acceptance?.detail ?? '').split('\n')[0].slice(0, 60),
  });
}

const taskSuccess = records.length === 0 ? 0 : succeeded / records.length;

console.log(`A dev run verification — ${dir}`);
console.log(`records: ${records.length}`);
console.log(
  'task | outcome | hidden acceptance | cost | tokens | suite line',
);
for (const row of rows) {
  console.log(
    `${row.task} | ${row.outcome} | ${row.acceptance} | $${row.costUsd} | ${row.tokens} | ${row.detail}`,
  );
}
console.log('---');
console.log(`succeeded: ${succeeded}/${records.length}  taskSuccess: ${taskSuccess.toFixed(4)}`);
console.log(`costUsd: $${cost.toFixed(6)}  tokens: ${tokens}  wallClockMs: ${wall}`);
if (Math.abs(taskSuccess - 1) > 1e-9) fail(`taskSuccess is ${taskSuccess}, not 1`);
if (Math.abs(cost - 0.1106331) > 1e-6) fail(`cost is $${cost.toFixed(6)}, not $0.110633`);

if (problems.length > 0) {
  console.error('VERIFICATION FAILED:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log('VERIFICATION OK — every record is a live run with a passed hidden suite and a transcript.');
