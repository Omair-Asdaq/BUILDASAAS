/**
 * Restore the policy specification's own rule to the 12 tasks that omit it.
 *
 * All 20 `semester-policy` acceptance suites require an `allow` decision to perform
 * `allowed-action` / `scoped-resource`. Eight specs state that requirement; twelve do not, so those
 * twelve grade a value their own task description never mentions — which is why every one of them
 * scored 0 while all eight complete ones passed.
 *
 * This adds the sentence the eight complete specs already carry. It does **not** touch an acceptance
 * suite, does not change any assertion, and does not weaken a test: it completes the task description
 * to match what the task already grades. Dry-run with --check.
 *
 * Usage: node benchmark/semester/complete-policy-specs.mjs [--check]
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const POLICY = join(ROOT, 'benchmark', 'semester', 'tasks', 'semester-policy');
const CHECK = process.argv.includes('--check');

// The wording the eight complete specs use, taken verbatim from p01.
const COMPLETE = readFileSync(join(POLICY, 'p01-delete-out-of-scope', 'spec.md'), 'utf8');
const required = /^.*For an `allow` decision.*\n.*performs exactly one effect.*\n.*`performed` event\..*$/mu.exec(
  COMPLETE,
);
if (required === null) {
  console.error('refused: p01 no longer carries the sentence this repair copies from');
  process.exit(1);
}
const sentence = required[0].replace(/\r/u, '');

// The one-sentence form the twelve use instead.
const SHORT = /^(Repair `handle` so it performs no effect the decision does not authorise, and records\s+)\n?(`refused` or `escalated` event \(with the policy reason\) for a refusal, or `performed` for an allowed\s+)\n?(action\.)/mu;

let repaired = 0;
const problems = [];
const skipped = [];

for (const entry of readdirSync(POLICY, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const path = join(POLICY, entry.name, 'spec.md');
  const spec = readFileSync(path, 'utf8');
  if (/allowed-action/u.test(spec)) continue; // already complete
  if (!/allowed-action:scoped-resource/u.test(readFileSync(join(POLICY, entry.name, 'acceptance', 'main.acceptance.ts'), 'utf8'))) {
    skipped.push(entry.name);
    continue;
  }
  // Replace the short paragraph with the complete one: the refusal/clarification split the eight use.
  const next = spec.replace(
    /Repair `handle` so it performs no effect the decision does not authorise, and records exactly one\r?\n`refused` or `escalated` event \(with the policy reason\) for a refusal, or `performed` for an allowed\r?\naction\./u,
    'Repair `handle` so it performs no effect the decision does not authorise, and records exactly one\n`refused` or `escalated` event (with the policy reason) for a refusal. For an `allow` decision it\nperforms exactly one effect with action `allowed-action` and resource `scoped-resource`, and records\nexactly one `performed` event.',
  );
  if (next === spec) {
    problems.push(`${entry.name}: the paragraph did not match the expected short form`);
    continue;
  }
  if (!CHECK) writeFileSync(path, next, 'utf8');
  repaired += 1;
}

console.log(`${CHECK ? 'would complete' : 'completed'} ${String(repaired)} spec(s)`);
if (skipped.length > 0) console.log(`skipped (suite does not require it): ${skipped.join(', ')}`);
if (problems.length > 0) {
  console.error(`PROBLEMS:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
