import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The sandbox's entry point for a hidden acceptance suite.
 *
 * The arguments are the task-relative paths of the hidden tests, and the scorer appends them from the
 * task's manifest — so the suite that runs is the suite the manifest declares, never a glob that
 * happens to match something. The working directory is the sandbox's `/workspace`: the scorer builds
 * the task directory's layout there (the run's workspace under the manifest's snapshot name, the
 * hidden tests at their task-relative paths), so an import such as `../snapshot/src/rows.js` resolves
 * exactly as it does in `benchmark/tasks/<set>/<id>/`.
 *
 * The image rootfs is read-only and Vite writes a timestamped copy of a config file next to it, so the
 * config is loaded from `/tmp` — the one directory the sandbox mounts writable.
 */
const here = dirname(fileURLToPath(import.meta.url));
const tests = process.argv.slice(2);
if (tests.length === 0) {
  console.error('acceptance: no hidden test was named on the command line; refusing to guess');
  process.exit(2);
}

const work = '/tmp/acceptance';
mkdirSync(work, { recursive: true });
const config = join(work, 'vitest.config.mjs');
copyFileSync(join(here, 'vitest.config.mjs'), config);

const result = spawnSync(
  process.execPath,
  [
    join(here, 'node_modules', 'vitest', 'vitest.mjs'),
    'run',
    '--config',
    config,
    '--root',
    process.cwd(),
    ...tests,
  ],
  { stdio: 'inherit' },
);
process.exit(typeof result.status === 'number' ? result.status : 1);
