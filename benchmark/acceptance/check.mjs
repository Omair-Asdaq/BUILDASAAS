import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The sandbox's build check: typecheck every TypeScript file in the mounted workspace with the
 * compiler installed in this image. It is the `checks` gate the agent path's tester stage requires —
 * without a real one here, `LIVE_AGENT_CHECKS` could only name a no-op, which would make the tester
 * stage vacuous and the A-vs-C comparison meaningless.
 *
 * `process.cwd()` is the sandbox's `/workspace`, so nothing outside the run's tree is read. No
 * tsconfig is needed (the fixtures carry none) and no network is used. Finding no TypeScript at all
 * is refused rather than reported as a pass: a check that cannot fail is not a check.
 */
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
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.d.ts') &&
      // A spec-derived test (the QA specialist's) is run by vitest, which strips its types; it is not
      // product code, and a coder that may not edit it must not be blocked by its typing.
      !entry.name.endsWith('.acceptance.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(root);
if (files.length === 0) {
  console.error('check: no TypeScript file found in the workspace; refusing to report a pass');
  process.exit(2);
}

// The compiler installed beside this script in the image (`/opt/acceptance/node_modules`). Resolving it
// from the script's own directory rather than a hard-coded path keeps the container behaviour identical
// while letting the same entry point be exercised offline from a checkout, where the compiler lives at
// the repository root. A missing compiler is an infrastructure failure (exit 2), never a code failure.
const here = dirname(fileURLToPath(import.meta.url));
const candidates = [
  join(here, 'node_modules', 'typescript', 'bin', 'tsc'),
  join(here, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
  join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
];
const tsc = candidates.find((candidate) => existsSync(candidate));
if (tsc === undefined) {
  console.error(
    `check: no TypeScript compiler found (looked in ${candidates.join(', ')}); this is an image defect, not a code failure`,
  );
  process.exit(2);
}

const result = spawnSync(
  process.execPath,
  [
    tsc,
    '--noEmit',
    '--strict',
    '--skipLibCheck',
    '--target',
    'es2022',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    ...files,
  ],
  { stdio: 'inherit', cwd: root },
);
process.exit(typeof result.status === 'number' ? result.status : 1);
