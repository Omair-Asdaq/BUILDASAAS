#!/usr/bin/env node
// Deterministic CLI for the UI audit. It never touches the real corpus or a model.
const args = process.argv.slice(2);
const command = args[0] ?? 'tasks';
const out = (line) => process.stdout.write(`${line}\n`);
const err = (line) => process.stderr.write(`${line}\n`);

if (command === 'verify-live') {
  err('fixture: live wiring is not configured (expected failure)');
  process.exit(1);
}

if (command === 'tasks' || command === 'self-test') {
  out(`fixture ${command}: start`);
  setTimeout(() => {
    out(`fixture ${command}: done`);
    process.exit(0);
  }, 700);
} else {
  out(`fixture ${command}: ${args.slice(1).join(' ')}`);
}
