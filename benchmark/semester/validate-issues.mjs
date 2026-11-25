#!/usr/bin/env node
/**
 * Validates the candidate public-issue list (`buildasaas-public-issue-candidates-v2.json`) against the
 * real repositories, and writes `benchmark/semester/issue-selected.json`.
 *
 * For every candidate whose issue is a real number, this checks:
 *   - the issue URL answers 200 and is an **issue**, not a pull request;
 *   - the PR URL answers 200 and is **merged**;
 *   - a local first-parent commit whose subject ends `(#PR)` exists — that is the **fixed revision**;
 *   - its parent exists locally — that is the **broken revision**.
 *
 * Nothing is inferred from the candidate file beyond `repo`, `issue` and `pr`. Network is used for the
 * two page checks; git is local. This is a research tool, not a gate.
 *
 * Usage: node benchmark/semester/validate-issues.mjs [--input <path>] [--limit 40]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(dirname(HERE), '.out', 'semester-src');
const OUT = join(HERE, 'issue-selected.json');

const LICENSES = {
  'pydantic/pydantic': 'MIT',
  'python-attrs/attrs': 'MIT',
  'pytest-dev/pytest': 'MIT',
  'pypa/packaging': 'Apache-2.0 OR BSD-2-Clause',
  'pallets/werkzeug': 'BSD-3-Clause',
  'pallets/flask': 'BSD-3-Clause',
  'urllib3/urllib3': 'MIT',
  'pallets/click': 'BSD-3-Clause',
  'dateutil/dateutil': 'Apache-2.0 OR BSD-3-Clause',
};

/**
 * Rows from an earlier validated selection that the candidate file no longer lists (for example, entries
 * that were picked up by `source-issues.mjs` from repositories beyond the original six). They are carried
 * into the new input so that regeneration does not silently drop an already-validated pair. Each is still
 * re-checked below: the merge is not a claim, only an input.
 */
const CARRY_OVER = JSON.parse(readFileSync(join(HERE, 'issue-selected.json'), 'utf8')).selected.map(
  ({ repo, issue, pr }) => ({ repo, issue, pr }),
);

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const INPUT = arg('input', 'C:/Users/abort/AppData/Local/Temp/buildasaas-public-issue-candidates-v2.json');
const LIMIT = Number(arg('limit', '0'));

/**
 * Issues whose regression check has actually been executed against the broken and fixed revisions. This
 * is separate from provenance validation: a link can resolve and both revisions can exist while no code
 * has ever been run. Only an executed check is evidence that the task measures the issue.
 */
const EXECUTED_REGRESSIONS = new Map([
  [
    'pydantic/pydantic#13507',
    {
      taskId: 'py01-pydantic-13507-pipeline-constraints',
      check: 'node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix',
      observed: 'pristine: AssertionError (None != 1); reference: clean pass; Docker, --network none',
    },
  ],
]);

function ensureClone(repo) {
  const dir = join(CACHE, repo.replace('/', '-'));
  if (existsSync(join(dir, '.git'))) {
    return dir;
  }
  mkdirSync(CACHE, { recursive: true });
  execFileSync('git', ['clone', '--filter=blob:none', '--no-checkout', '--depth=500', `https://github.com/${repo}`, dir], {
    stdio: 'ignore',
  });
  return dir;
}

function git(args, cwd) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function page(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'buildasaas-semester-validate', accept: 'text/html' } });
  return { status: response.status, url: response.url, text: await response.text() };
}

function titleOf(html) {
  const match = /<title>([^<]*)<\/title>/i.exec(html);
  return match === null ? '' : match[1].replace(/\s+/g, ' ').trim();
}

async function main() {
  const raw = JSON.parse(readFileSync(INPUT, 'utf8').replace(/^\uFEFF/, ''));
  const fromFile = (Array.isArray(raw) ? raw : raw.candidates ?? []).filter(
    (candidate) => typeof candidate.issue === 'number' && candidate.issue > 1000,
  );
  // Rows the candidate file dropped are merged back in, then deduplicated against the file's own rows.
  const merged = [...fromFile];
  for (const row of CARRY_OVER) {
    if (!merged.some((c) => c.repo === row.repo && c.issue === row.issue)) merged.push(row);
  }
  const withRealIssue = merged;
  // Deduplicate **before** the selection limit. The same issue can appear twice (a duplicate row, or a
  // main PR plus its backport); two rows for one repo+issue are one task, and letting them consume two
  // of the forty slots would silently shrink the set.
  const seenIssue = new Set();
  const candidates = [];
  const rejected = [];
  for (const candidate of withRealIssue) {
    const key = `${candidate.repo}#${candidate.issue}`;
    if (seenIssue.has(key)) {
      rejected.push({ repo: candidate.repo, issue: candidate.issue, pr: candidate.pr, reason: 'duplicate repo+issue' });
      continue;
    }
    seenIssue.add(key);
    candidates.push(candidate);
  }
  const selected = [];
  const byRepo = new Map();
  for (const candidate of candidates) {
    byRepo.set(candidate.repo, [...(byRepo.get(candidate.repo) ?? []), candidate]);
  }

  for (const [repo, list] of byRepo) {
    let clone;
    try {
      clone = ensureClone(repo);
    } catch (error) {
      for (const candidate of list) {
        rejected.push({ repo, issue: candidate.issue, pr: candidate.pr, reason: `clone failed: ${String(error)}` });
      }
      continue;
    }
    // The squash/merge commit on the first-parent history carries the PR number in its subject. A 500
    // commit shallow clone can hold more than 800 first-parent merges, so the window has to be wide
    // enough to cover the whole local history or a valid pair is silently reported as "not found".
    const collect = (extra) => {
      const fixes = new Map();
      for (const line of git(['log', '--format=%H%x09%s', '-20000', ...extra, 'HEAD'], clone).split('\n')) {
        // Two subject shapes name the PR: a squash commit ends in `(#123)`; a merge commit begins
        // `Merge pull request #123 from ...`. Both are first-class; only one was recognised before, so
        // every GitHub-merged PR was reported as missing.
        const squash = /^([0-9a-f]{40})\t(.*)\(#(\d+)\)\s*$/.exec(line);
        const merge = squash === null ? /^([0-9a-f]{40})\tMerge pull request #(\d+) from /.exec(line) : null;
        const match = squash ?? merge;
        if (match !== null) {
          const pr = Number(match[3] ?? match[2]);
          if (!fixes.has(pr)) fixes.set(pr, { sha: match[1], subject: line.split('\t')[1] ?? '' });
        }
      }
      return fixes;
    };
    // Some merges reach this clone only through a fetched branch ref, not the first-parent chain; the
    // wider fallback is used solely when the strict lookup finds nothing. The message is read from the
    // commit object, which exists even when the commit is not on the logged refs.
    const byPr = collect(['--first-parent']);
    const fixesAll = (pr) => {
      if (!byPr.has(pr)) {
        for (const [key, value] of collect(['--all'])) {
          if (!byPr.has(key)) byPr.set(key, value);
        }
      }
      const found = byPr.get(pr);
      if (found === undefined) return undefined;
      let subject = found.subject;
      try {
        const message = git(['log', '-1', '--format=%s', found.sha], clone).trim();
        if (message !== '') subject = message;
      } catch {
        // The subject from the listing is the fallback; it was captured with the same commit.
      }
      return { fixedRevision: found.sha, subject };
    };

    for (const candidate of list) {
      if (LIMIT > 0 && selected.length >= LIMIT) {
        break;
      }
      const fix = fixesAll(candidate.pr);
      if (fix === undefined) {
        rejected.push({ repo, issue: candidate.issue, pr: candidate.pr, reason: 'no first-parent commit names this PR' });
        continue;
      }
      let brokenRevision;
      try {
        brokenRevision = git(['rev-parse', `${fix.fixedRevision}^`], clone).trim();
      } catch {
        rejected.push({ repo, issue: candidate.issue, pr: candidate.pr, reason: 'fix parent not in the shallow clone' });
        continue;
      }
      if (!/^[0-9a-f]{40}$/.test(brokenRevision)) {
        rejected.push({ repo, issue: candidate.issue, pr: candidate.pr, reason: 'no broken revision' });
        continue;
      }
      try {
        const issuePage = await page(`https://github.com/${repo}/issues/${candidate.issue}`);
        await sleep(200);
        if (issuePage.status !== 200 || issuePage.url.includes('/pull/')) {
          rejected.push({
            repo,
            issue: candidate.issue,
            pr: candidate.pr,
            reason: `issue page ${String(issuePage.status)} ${issuePage.url}`,
          });
          continue;
        }
        const prPage = await page(`https://github.com/${repo}/pull/${candidate.pr}`);
        await sleep(200);
        const merged = /merged/i.test(prPage.text) && !/open pull request/i.test(prPage.text);
        if (prPage.status !== 200 || !merged) {
          rejected.push({ repo, issue: candidate.issue, pr: candidate.pr, reason: `PR page ${String(prPage.status)} not merged` });
          continue;
        }
        const key = `${repo}#${candidate.issue}`;
        selected.push({
          repo,
          licenseSpdx: LICENSES[repo] ?? 'unknown',
          issue: candidate.issue,
          issueUrl: `https://github.com/${repo}/issues/${candidate.issue}`,
          issueTitle: titleOf(issuePage.text).replace(/^[^:]*: /, '').replace(/ · Issue #\d+.*$/, ''),
          pr: candidate.pr,
          prUrl: `https://github.com/${repo}/pull/${candidate.pr}`,
          subject: fix.subject,
          brokenRevision,
          fixedRevision: fix.fixedRevision,
          // Two different facts, and neither implies the other:
          //   provenanceValidated — the issue and merged PR pages resolved, and both revisions are local
          //                         git objects. This is what this command checks.
          //   regressionExecuted  — a regression check has actually been run against the broken and fixed
          //                         revisions (Docker discrimination). This command does not run code.
          provenanceValidated: true,
          regressionExecuted: EXECUTED_REGRESSIONS.has(key),
        });
      } catch (error) {
        rejected.push({ repo, issue: candidate.issue, pr: candidate.pr, reason: String(error) });
      }
    }
    console.log(`${repo}: ${String(list.length)} candidate(s), ${String(selected.filter((s) => s.repo === repo).length)} validated`);
  }

  writeFileSync(
    OUT,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        rule:
          'A selected row pins the issue URL, the merged PR, the fixed revision (first-parent commit naming the PR) ' +
          'and the broken revision (its parent). The page checks are live; the revisions are local git facts. ' +
          '`provenanceValidated` means only that: the links resolved and both revisions exist. ' +
          '`regressionExecuted` means a check was actually run against broken and fixed code; it is recorded ' +
          'separately and is false until `discriminate` has been run for that task.',
        distinctRepoIssuePairs: new Set(selected.map((entry) => `${entry.repo}#${entry.issue}`)).size,
        selected,
        executedRegressionChecks: [...EXECUTED_REGRESSIONS.entries()].map(([key, value]) => ({ key, ...value })),
        rejected,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  console.log(`wrote ${String(selected.length)} selected, ${String(rejected.length)} rejected to ${OUT}`);
}

await main();
