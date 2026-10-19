// Checks that a held-out task's hidden suite catches the wrong readings it was written to catch: each mutant is the
// task's reference with a few exact edits (a plausible wrong solution), run through the gate's own vitest runner.
// A mutant the suite passes is reported as SURVIVED. Usage: node run-mutants.mjs <benchmark dir> <mutants.json>
// mutants.json: [{ "set", "task", "name", "edits": [{ "file": "src/x.ts", "old": "...", "new": "..." }] }]
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const benchmark = process.argv[2];
const mutants = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const gate = await import(pathToFileURL(join(benchmark, 'dist', 'discriminating.js')).href);
const scoreRoot = join(benchmark, '.out', 'mutants-heldout');
const runner = gate.localVitestRunner({ scoreRoot, timeoutMs: 120000 });

let survived = 0;
for (const mutant of mutants) {
  const dir = join(benchmark, 'heldout', 'tasks', mutant.set, mutant.task);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const task = { manifest, dir, hash: 'unrecorded' };
  const scoreDir = join(scoreRoot, `${mutant.task}--${mutant.name}`);
  gate.writeScoreRoot({ task, sourceDir: join(dir, manifest.snapshot), scoreDir });
  const snapshot = join(scoreDir, manifest.snapshot);
  cpSync(join(dir, 'reference'), snapshot, { recursive: true });
  for (const edit of mutant.edits) {
    const path = join(snapshot, edit.file);
    const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    const count = text.split(edit.old).length - 1;
    if (count !== 1) {
      throw new Error(`${mutant.task}/${mutant.name}: "${edit.old.slice(0, 60)}" occurs ${count} times in ${edit.file}`);
    }
    writeFileSync(path, text.replace(edit.old, edit.new));
  }
  const result = await runner.run({ task, scoreDir });
  const failed = result.report?.numFailedTests ?? null;
  const total = result.report?.numTotalTests ?? null;
  const caught = result.infrastructure === null && result.exitCode !== 0;
  if (!caught) survived += 1;
  const why = result.infrastructure ?? (failed === null ? `exit ${result.exitCode}` : `${failed} of ${total} test(s) fail`);
  console.log(`${caught ? 'caught  ' : 'SURVIVED'} ${mutant.task} / ${mutant.name}: ${why}`);
}
console.log(survived === 0 ? `\nALL ${mutants.length} MUTANTS CAUGHT` : `\n${survived} MUTANT(S) SURVIVED`);
process.exit(survived === 0 ? 0 : 1);
