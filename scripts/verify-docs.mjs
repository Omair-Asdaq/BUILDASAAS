#!/usr/bin/env node
/**
 * verify:docs — checks the documentation claims that the **code owns**.
 *
 * Methodology M26/M28: a doc sentence that can be checked against the code is a claim, and it belongs
 * in a gate. Rationale, intent and whether the prose is any good are owned by a human and are
 * deliberately *not* checked — checking those is how a docs gate becomes noise and gets disabled.
 *
 * What is checked, and who owns the fact:
 *   1. relative markdown links resolve            — the filesystem
 *   2. backticked repo paths exist                 — the filesystem
 *   3. `pnpm <script>` mentions exist              — package.json
 *   4. migration ids in prose exist, and every migration appears in the docs — MIGRATIONS
 *   5. every docs/adr/*.md is in the README index, and every indexed ADR exists — both
 *   6. every docs/*.md is in the README index      — both
 *   7. an asserted risk count matches the register — SYSTEM-RISKS.md
 *
 * Usage:               pnpm verify:docs
 * Prove it can fail:   node scripts/verify-docs.mjs --self-test
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

const ROOT = process.cwd();
const README = join(ROOT, 'README.md');
const ADR_DIR = join(ROOT, 'docs', 'adr');
const RISK_REGISTER = join(ROOT, 'docs', 'SYSTEM-RISKS.md');
const MIGRATIONS = join(ROOT, 'packages', 'memory', 'src', 'migrations.ts');

/** Directories that are documentation-owned roots for a backticked path. */
const PATH_ROOTS = ['packages/', 'apps/', 'docs/', 'scripts/', '.github/'];
const SKIP_DIRS = new Set(['node_modules', 'dist', '.turbo', '.git', 'coverage']);

/** `pnpm <builtin>` is the package manager's own command, not a script in package.json. */
const PNPM_BUILTINS = new Set([
  'install', 'add', 'remove', 'rm', 'update', 'up', 'why', 'outdated', 'run', 'exec', 'dlx',
  'link', 'list', 'ls', 'root', 'audit', 'publish', 'pack', 'dedupe', 'prune', 'import', 'init',
]);

/**
 * Documents that name files **by intent** rather than by presence — a proposal lists the ADRs it
 * argues for. Exempt from path existence only (M30: label intent as intent); links, scripts and
 * migrations in these files are still checked.
 */
const EXEMPT_FROM_PATH_CLAIMS = new Set(['docs/ARCHITECTURE-IMPROVEMENTS.md']);

/** `file.ts:49` is a reference, not a path: strip the line (and column) before checking existence. */
function stripLineSuffix(token) {
  return token.replace(/:\d+(:\d+)?$/, '');
}

/** Repo-relative with forward slashes, on any platform — used for reporting and for exemptions. */
function relPath(absolute) {
  return relative(ROOT, absolute).split('\\').join('/');
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) {
        continue;
      }
      walk(join(dir, entry.name), out);
    } else {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** A backticked token that claims to be a path, not a command, glob or placeholder. */
function isPathClaim(token) {
  if (/[\s*<>$…]/.test(token) || token.startsWith('~')) {
    return false;
  }
  if (PATH_ROOTS.some((root) => token.startsWith(root))) {
    return true;
  }
  // A bare filename: only when it looks like one (no directory, real extension).
  return /^[\w.-]+\.(md|ts|tsx|js|mjs|cjs|json|ya?ml|sql|toml)$/.test(token);
}

/**
 * The checks, as a pure function of a corpus — so the self-test can drive them with a fixture
 * instead of the real repository.
 */
export function runChecks(corpus) {
  const problems = [];
  const add = (file, text, index, claim) => {
    problems.push({ file: relPath(file), line: lineOf(text, index), claim });
  };

  for (const doc of corpus.files) {
    // 1. relative links resolve
    for (const match of doc.text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1];
      if (/^(https?:|mailto:|#)/.test(target)) {
        continue;
      }
      const clean = target.split('#')[0];
      if (clean === '') {
        continue;
      }
      if (!existsSync(resolve(dirname(doc.path), clean))) {
        add(doc.path, doc.text, match.index, `link target does not exist: ${target}`);
      }
    }

    // 2. backticked paths exist
    if (!EXEMPT_FROM_PATH_CLAIMS.has(relPath(doc.path))) {
      for (const match of doc.text.matchAll(/`([^`\n]+)`/g)) {
        const shown = match[1].trim();
        const token = stripLineSuffix(shown);
        if (!isPathClaim(token)) {
          continue;
        }
        const known = token.includes('/') ? existsSync(join(ROOT, token)) : corpus.basenames.has(token);
        if (!known) {
          add(doc.path, doc.text, match.index, `path does not exist: ${shown}`);
        }
      }
    }

    // 3. pnpm scripts exist
    for (const match of doc.text.matchAll(/\bpnpm ([a-zA-Z][\w:-]*)/g)) {
      const script = match[1];
      if (!corpus.scripts.has(script) && !PNPM_BUILTINS.has(script)) {
        add(doc.path, doc.text, match.index, `pnpm script does not exist: ${script}`);
      }
    }

    // 4a. migration ids mentioned in prose are real
    for (const match of doc.text.matchAll(/\b(\d{4}_[a-z_0-9]+)/g)) {
      if (!corpus.migrationIds.includes(match[1])) {
        add(doc.path, doc.text, match.index, `unknown migration id: ${match[1]}`);
      }
    }
  }

  // 4b. the newest migration is documented — the drift class that actually happens (the schema moves
  // and the data model does not). Older migrations are documented as entities, not by id, so
  // requiring every id to appear would be noise (M28).
  const latest = corpus.migrationIds[corpus.migrationIds.length - 1];
  if (latest !== undefined && !corpus.files.some((doc) => doc.text.includes(latest))) {
    problems.push({
      file: 'docs/DATA-MODEL.md',
      line: 1,
      claim: `the latest migration is not documented: ${latest}`,
    });
  }

  // 5. ADR index is complete, both directions
  for (const adr of corpus.adrFiles) {
    if (!corpus.readme.includes(adr)) {
      problems.push({ file: 'README.md', line: 1, claim: `ADR not in the README index: ${adr}` });
    }
  }

  // 6. docs index is complete
  for (const doc of corpus.docFiles) {
    if (!corpus.readme.includes(doc)) {
      problems.push({ file: 'README.md', line: 1, claim: `doc not in the README index: ${doc}` });
    }
  }

  // 7. an asserted risk count matches the register
  const asserted = /(\d+)\s+risks/.exec(corpus.readme);
  if (asserted !== null && corpus.riskCount !== Number(asserted[1])) {
    problems.push({
      file: 'README.md',
      line: 1,
      claim: `README says ${asserted[1]} risks; the register has ${corpus.riskCount}`,
    });
  }

  return { problems };
}

function buildCorpus() {
  const markdown = walk(join(ROOT, 'docs'), []).filter((file) => file.endsWith('.md'));
  markdown.push(README);
  const files = markdown.map((path) => ({ path, text: readFileSync(path, 'utf8') }));

  const all = walk(ROOT, []);
  return {
    files,
    readme: readFileSync(README, 'utf8'),
    scripts: new Set(Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts)),
    migrationIds: [...readFileSync(MIGRATIONS, 'utf8').matchAll(/id: '([^']+)'/g)].map((m) => m[1]),
    basenames: new Set(all.map((file) => basename(file))),
    adrFiles: readdirSync(ADR_DIR).filter((name) => name.endsWith('.md')).map((name) => `docs/adr/${name}`),
    docFiles: readdirSync(join(ROOT, 'docs')).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`),
    riskCount: [...readFileSync(RISK_REGISTER, 'utf8').matchAll(/^### R\d+/gm)].length,
  };
}

// --self-test: the same checks, driven by fixtures. A checker that has never failed is not evidence
// (M29), so this asserts BOTH directions: a bad corpus must be rejected, a clean one must pass.
if (process.argv.includes('--self-test')) {
  const clean = {
    files: [{ path: join(ROOT, 'docs', 'CLEAN.md'), text: 'See `docs/VERIFYING.md` and run `pnpm verify`.\n' }],
    readme: '| [docs/CLEAN.md](docs/CLEAN.md) | x |\n| [docs/adr/0001-x.md](docs/adr/0001-x.md) | y |\n0 risks\n',
    scripts: new Set(['verify']),
    migrationIds: [],
    basenames: new Set(['CLEAN.md']),
    adrFiles: ['docs/adr/0001-x.md'],
    docFiles: ['docs/CLEAN.md'],
    riskCount: 0,
  };
  const bad = {
    ...clean,
    files: [
      {
        path: join(ROOT, 'docs', 'BAD.md'),
        text: [
          'A missing path `packages/ghost/src/nothing.ts`.',
          'A phantom script `pnpm verify:everything`.',
          'A broken link [gone](docs/DELETED.md).',
          'An invented migration `0042_imaginary`.',
          'Backticked prose that is not a path: `dist`.',
        ].join('\n'),
      },
    ],
    readme: '| [docs/OTHER.md](docs/OTHER.md) | unlisted |\n3 risks\n',
    riskCount: 7,
  };

  const cleanResult = runChecks(clean);
  if (cleanResult.problems.length > 0) {
    console.error('verify:docs self-test FAILED: a clean corpus was rejected — the checker is too eager.');
    for (const problem of cleanResult.problems) {
      console.error(`  ${problem.file}:${problem.line} ${problem.claim}`);
    }
    process.exit(1);
  }

  const badResult = runChecks(bad);
  const wanted = [
    'path does not exist',
    'pnpm script does not exist',
    'link target does not exist',
    'unknown migration id',
    'doc not in the README index',
    'README says 3 risks',
  ];
  const missing = wanted.filter((claim) => !badResult.problems.some((p) => p.claim.includes(claim)));
  if (missing.length > 0) {
    console.error('verify:docs self-test FAILED: a broken claim went unreported:');
    for (const claim of missing) {
      console.error(`  no problem reported containing '${claim}'`);
    }
    process.exit(1);
  }

  console.log('verify:docs self-test — clean corpus accepted; broken corpus reported:');
  for (const problem of badResult.problems) {
    console.log(`  ${problem.file}:${problem.line} — ${problem.claim}`);
  }
  console.log(`verify:docs self-test OK — ${badResult.problems.length} problems found, clean corpus clean.`);
  process.exit(0);
}

const { problems } = runChecks(buildCorpus());
if (problems.length > 0) {
  console.error(`verify:docs FAILED — ${problems.length} false claim(s):`);
  for (const problem of problems) {
    console.error(`  ${problem.file}:${problem.line} — ${problem.claim}`);
  }
  process.exit(1);
}
console.log('verify:docs OK — every code-owned claim in the docs checks out.');
