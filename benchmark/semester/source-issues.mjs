#!/usr/bin/env node
/**
 * Finds **real, public Python issues** with merged fixes, and writes a candidate list with verified
 * provenance. This is the research step behind `issue-tasks.mjs`; it is not part of any gate and it
 * calls the network.
 *
 * For each repository it:
 *   1. keeps a filtered, no-checkout clone under `benchmark/.out/semester-src/` (gitignored);
 *   2. reads recent first-parent commits and keeps those whose subject ends in `(#PR)`;
 *   3. fetches the PR page (plain HTTPS, no API quota) and extracts `Fixes #123` / `Closes #123`;
 *   4. verifies the issue page answers 200 and is an issue, not a pull request;
 *   5. resolves the **broken revision** locally as the fix commit's parent, and the **fixed revision**
 *      as the fix commit itself;
 *   6. requires the fix to touch at least one non-test `.py` file and one test file.
 *
 * Output: `benchmark/semester/issue-sources.json`.
 *
 * Usage: node benchmark/semester/source-issues.mjs [--per-repo 8] [--repos a,b]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(dirname(HERE), '.out', 'semester-src');
const OUT = join(HERE, 'issue-sources.json');

const REPOS = [
  ['pallets/flask', 'BSD-3-Clause'],
  ['psf/requests', 'Apache-2.0'],
  ['pallets/click', 'BSD-3-Clause'],
  ['pytest-dev/pytest', 'MIT'],
  ['dateutil/dateutil', 'Apache-2.0 OR BSD-3-Clause'],
  ['encode/httpx', 'BSD-3-Clause'],
  ['tiangolo/fastapi', 'MIT'],
  ['pydantic/pydantic', 'MIT'],
  ['sqlalchemy/sqlalchemy', 'MIT'],
  ['django/django', 'BSD-3-Clause'],
  ['scrapy/scrapy', 'BSD-3-Clause'],
  ['urllib3/urllib3', 'MIT'],
  ['arrow-py/arrow', 'Apache-2.0'],
  ['marshmallow-code/marshmallow', 'MIT'],
  ['python-attrs/attrs', 'MIT'],
  ['pallets/jinja', 'BSD-3-Clause'],
  ['aio-libs/aiohttp', 'Apache-2.0'],
  ['redis/redis-py', 'MIT'],
  ['python-poetry/poetry', 'MIT'],
  ['tox-dev/tox', 'MIT'],
];

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const PER_REPO = Number(arg('per-repo', '8'));
const ONLY = (arg('repos', '') || '').split(',').filter((name) => name !== '');

function cloneName(repo) {
  return repo.replace('/', '-');
}

function ensureClone(repo) {
  const dir = join(CACHE, cloneName(repo));
  if (existsSync(join(dir, '.git'))) {
    return dir;
  }
  mkdirSync(CACHE, { recursive: true });
  execFileSync(
    'git',
    ['clone', '--filter=blob:none', '--no-checkout', '--depth=600', `https://github.com/${repo}`, dir],
    { stdio: 'ignore' },
  );
  return dir;
}

function git(args, cwd) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function page(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'buildasaas-semester-sourcing', accept: 'text/html' } });
  return { status: response.status, url: response.url, text: await response.text() };
}

function titleOf(html) {
  const match = /<title>([^<]*)<\/title>/i.exec(html);
  return match === null ? '' : match[1].replace(/\s+/g, ' ').trim();
}

async function main() {
  const candidates = [];
  const skipped = [];
  for (const [repo, licenseSpdx] of REPOS) {
    if (ONLY.length > 0 && !ONLY.includes(repo)) {
      continue;
    }
    let clone;
    try {
      clone = ensureClone(repo);
    } catch (error) {
      skipped.push({ repo, reason: `clone failed: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    let log;
    try {
      log = git(['log', '--format=%H%x09%s', '-600', '--first-parent', 'HEAD'], clone);
    } catch (error) {
      skipped.push({ repo, reason: `log failed: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    const fixes = log
      .split('\n')
      .map((line) => /^([0-9a-f]{40})\t(.*)\(#(\d+)\)\s*$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => ({ fixedRevision: match[1], subject: match[2].trim(), pr: Number(match[3]) }))
      .slice(0, PER_REPO);

    for (const fix of fixes) {
      try {
        const pr = await page(`https://github.com/${repo}/pull/${fix.pr}`);
        await sleep(250);
        if (pr.status !== 200) {
          skipped.push({ repo, pr: fix.pr, reason: `PR page ${String(pr.status)}` });
          continue;
        }
        const linked = /(?:fixes|closes|resolves)[^#\n]{0,120}#(\d+)/i.exec(pr.text);
        if (linked === null) {
          skipped.push({ repo, pr: fix.pr, reason: 'no Fixes #N in the PR page' });
          continue;
        }
        const issue = Number(linked[1]);
        const issuePage = await page(`https://github.com/${repo}/issues/${issue}`);
        await sleep(250);
        if (issuePage.status !== 200 || issuePage.url.includes('/pull/')) {
          skipped.push({ repo, pr: fix.pr, issue, reason: `issue page ${String(issuePage.status)} ${issuePage.url}` });
          continue;
        }
        const brokenRevision = git(['rev-parse', `${fix.fixedRevision}^`], clone).trim();
        if (!/^[0-9a-f]{40}$/.test(brokenRevision)) {
          skipped.push({ repo, pr: fix.pr, reason: 'no parent revision' });
          continue;
        }
        const names = git(['show', '--format=', '--name-only', fix.fixedRevision], clone)
          .split('\n')
          .map((name) => name.trim())
          .filter((name) => name !== '');
        const sources = names.filter(
          (name) => name.endsWith('.py') && !/(^|\/)(test|tests)\//.test(name) && !/test_.*\.py$|_test\.py$/.test(name),
        );
        const tests = names.filter((name) => name.endsWith('.py') && /test/i.test(name));
        if (sources.length === 0 || tests.length === 0) {
          skipped.push({ repo, pr: fix.pr, issue, reason: `not a source+test fix (${String(names.length)} file(s))` });
          continue;
        }
        candidates.push({
          repo,
          licenseSpdx,
          issue,
          issueUrl: `https://github.com/${repo}/issues/${issue}`,
          issueTitle: titleOf(issuePage.text).replace(/^[^:]*: /, '').replace(/ · Issue #\d+.*$/, ''),
          pr: fix.pr,
          subject: fix.subject,
          brokenRevision,
          fixedRevision: fix.fixedRevision,
          sourceFiles: sources,
          testFiles: tests,
        });
      } catch (error) {
        skipped.push({ repo, pr: fix.pr, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    console.log(`${repo}: ${String(fixes.length)} fix commit(s) scanned, ${String(candidates.filter((c) => c.repo === repo).length)} candidate(s)`);
  }

  writeFileSync(
    OUT,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), repositoryCount: REPOS.length, candidates, skipped }, null, 2)}\n`,
    'utf8',
  );
  console.log(`wrote ${String(candidates.length)} candidate(s) to ${OUT}`);
  if (skipped.length > 0) {
    console.log(`${String(skipped.length)} skipped; first five:`);
    for (const entry of skipped.slice(0, 5)) {
      console.log(`  ${entry.repo}${entry.pr === undefined ? '' : `#${String(entry.pr)}`}: ${entry.reason}`);
    }
  }
}

await main();
