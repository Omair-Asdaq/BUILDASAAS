import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The sandbox's suite check: run the repository's **own** tests — every `*.test.ts` file in the mounted
 * workspace — with the vitest installed in this image, and fail if any fails. It is the second of the
 * `checks` B and C run during a run (`check.mjs` typechecks; this executes), so "B = A + test execution"
 * runs the tests a repository already has, which the agent can read, and never a hidden one: hidden
 * suites are named `*.acceptance.ts` and are never in the workspace.
 *
 * A repository with no `*.test.ts` file passes, saying so. This check exists to run what a repository
 * has, not to require that it has something; the typecheck is the check that refuses an empty
 * workspace.
 *
 * `process.cwd()` is the sandbox's `/workspace`; the config is loaded from `/tmp` because the image
 * rootfs is read-only (as for `run.mjs`). No network is used.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = process.cwd();

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else if (entry.name.endsWith('.test.ts')) {
      out.push(relative(root, full));
    }
  }
  return out;
}

const tests = walk(root);
if (tests.length === 0) {
  console.log('suite: the repository has no *.test.ts file, so there is nothing of its own to run');
  process.exit(0);
}

const work = '/tmp/suite';
mkdirSync(work, { recursive: true });
const config = join(work, 'suite.config.mjs');
copyFileSync(join(here, 'suite.config.mjs'), config);

const result = spawnSync(
  process.execPath,
  [
    join(here, 'node_modules', 'vitest', 'vitest.mjs'),
    'run',
    '--config',
    config,
    '--root',
    root,
    ...tests,
  ],
  { stdio: 'inherit' },
);
process.exit(typeof result.status === 'number' ? result.status : 1);
