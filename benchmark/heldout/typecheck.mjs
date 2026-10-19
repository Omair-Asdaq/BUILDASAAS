// Typechecks each held-out task as the acceptance image's `check.mjs` does a run's workspace: `tsc --strict` over
// every .ts file except *.d.ts and *.acceptance.ts, once on the snapshot and once on the snapshot with the reference
// applied. A task whose reference fails it cannot pass a run's checks, so a correct run of it would be scored a
// failure. The flags are check.mjs's, copied: check.mjs is built into the image and names the image's compiler.
// This uses the repository's TypeScript instead (5.9 against the image's 5.7).
// Copies go under <benchmark>/.out/typecheck-heldout, so `vitest` resolves from the repository's node_modules as it
// does from /node_modules in the image. Usage: node typecheck.mjs <benchmark dir> [set ...]
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const benchmark = process.argv[2];
const sets = process.argv.length > 3 ? process.argv.slice(3) : ['heldout-standard', 'heldout-hard'];
const tsc = join(benchmark, '..', 'node_modules', 'typescript', 'bin', 'tsc');
const out = join(benchmark, '.out', 'typecheck-heldout');
const CHECK_FLAGS = ['--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler'];

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !entry.name.endsWith('.acceptance.ts')) files.push(full);
  }
  return files;
}

function check(dir) {
  const files = walk(dir);
  if (files.length === 0) return { ok: false, text: 'no TypeScript file found; check.mjs refuses to report a pass' };
  const result = spawnSync(process.execPath, [tsc, ...CHECK_FLAGS, ...files], { cwd: dir, encoding: 'utf8' });
  return { ok: result.status === 0, text: `${result.stdout}${result.stderr}`.trim() };
}

function excerpt(label, text) {
  return `  ${label}:\n${text.split('\n').slice(0, 12).map((line) => `    ${line}`).join('\n')}`;
}

let ok = true;
for (const set of sets) {
  const setDir = join(benchmark, 'heldout', 'tasks', set);
  for (const id of readdirSync(setDir).sort()) {
    const task = join(setDir, id);
    const base = join(out, id);
    rmSync(base, { recursive: true, force: true });
    cpSync(join(task, 'snapshot'), join(base, 'snapshot'), { recursive: true });
    const snapshot = check(join(base, 'snapshot'));
    let reference = { ok: true, text: '(no reference)' };
    if (existsSync(join(task, 'reference'))) {
      cpSync(join(task, 'snapshot'), join(base, 'reference'), { recursive: true });
      cpSync(join(task, 'reference'), join(base, 'reference'), { recursive: true });
      reference = check(join(base, 'reference'));
    }
    ok = ok && snapshot.ok && reference.ok;
    console.log(`${snapshot.ok && reference.ok ? 'ok ' : 'BAD'} ${id}: snapshot ${snapshot.ok ? 'ok' : 'FAILS'}, reference ${reference.ok ? 'ok' : 'FAILS'}`);
    if (!snapshot.ok) console.log(excerpt('snapshot', snapshot.text));
    if (!reference.ok) console.log(excerpt('reference', reference.text));
  }
}
console.log(ok ? '\nTYPECHECK OK' : '\nTYPECHECK NOT OK');
process.exit(ok ? 0 : 1);
