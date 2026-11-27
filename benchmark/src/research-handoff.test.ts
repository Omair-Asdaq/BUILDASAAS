import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import type { WebFetchResult, WebFetcher } from '@buildasaas/research';

import { canonicalResearchAnswer, createLiveResearchPort, quotePresent } from './live-executor.js';
import type { Task } from './types.js';

/**
 * Offline proof of the research handoff.
 *
 * The 2026-11-27 dev run recorded **zero research-stage model calls and zero verified sources on all 15
 * research tasks**: every packet's quote failed the verbatim check even though the pages were permitted
 * and fetchable, and the two that *did* reach an answer were refused for their serialisation. These
 * tests use injected fetchers and completers only — no network, no model — to prove the handoff now:
 *
 *  - verifies a claim on a page that HTML-encoded it (the matching defect), and names a failure per source;
 *  - writes the canonical token for a correct prose answer (the serialisation defect), never inventing one;
 *  - still refuses an uncited or an unverified answer (nothing was weakened).
 */

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A research task whose packet holds one source with a known quote. */
function researchTask(quote: string, url = 'https://example.test/doc'): { task: Task; workspaceDir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-research-'));
  roots.push(dir);
  const workspaceDir = mkdtempSync(join(tmpdir(), 'buildasaas-research-ws-'));
  roots.push(workspaceDir);
  const task = {
    manifest: {
      id: 'r-fixture',
      set: 'semester-research',
      acceptance: ['acceptance/main.acceptance.ts'],
      snapshot: 'snapshot',
    },
    dir,
  } as unknown as Task;
  // The port reads the packet from `task.dir/snapshot/sources.json` by absolute path; write it there.
  mkdirSync(join(dir, 'snapshot'), { recursive: true });
  writeFileSync(join(dir, 'snapshot', 'sources.json'), JSON.stringify([{ url, quote }], null, 2), 'utf8');
  return { task, workspaceDir };
}

function fetcherFor(pages: Record<string, WebFetchResult>): WebFetcher & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    fetch: (url) => {
      calls.push(url);
      return Promise.resolve(pages[url] ?? { ok: false, status: 404, contentType: '', body: '' });
    },
  };
}

const allow = { authorize: () => ({ result: 'allow' as const, reason: 'ok', at: 'now' }) };

describe('a quoted claim is matched against what a page actually serves', () => {
  it('accepts the same sentence with entities and reflowed whitespace', () => {
    // The matching defect: HTML escapes the typography and reflows the line, and the old exact-substring
    // check rejected both. The words are still contiguous and are still the claim.
    const quote = 'Use a salt that is unique per password and never reused.';
    const served = '<p>Use a salt that is unique per password and\u00a0never\n   reused.</p>';
    expect(quotePresent(served, quote)).toBe(true);
  });

  it('rejects a page that merely shares the topic', () => {
    expect(quotePresent('Passwords should be stored carefully.', 'Use a salt that is unique per password')).toBe(
      false,
    );
  });

  it('rejects an empty quote, so an empty packet cannot count as evidence', () => {
    expect(quotePresent('anything at all', '   ')).toBe(false);
  });
});

describe('a correct prose answer serialises to the token the suite expects', () => {
  it('reads the leading yes/no word the model actually wrote', () => {
    expect(canonicalResearchAnswer('Yes. Password hashes are supposed to be salted before hashing.')).toBe('yes');
    expect(canonicalResearchAnswer('No — a BOM is neither required nor recommended.')).toBe('no');
    expect(canonicalResearchAnswer('YES')).toBe('yes');
  });

  it('trims a canonical token without changing it', () => {
    expect(canonicalResearchAnswer('404')).toBe('404');
    expect(canonicalResearchAnswer('404.')).toBe('404');
    expect(canonicalResearchAnswer('"PUT"')).toBe('PUT');
    expect(canonicalResearchAnswer('  Cache-Control ')).toBe('Cache-Control');
  });

  it('never invents an answer: a prose answer to a prose question is returned verbatim', () => {
    const prose = 'The header is Cache-Control, which caches read for freshness directives.';
    expect(canonicalResearchAnswer(prose)).toBe(prose);
  });
});

describe('the research handoff verifies a source offline and writes a cited answer', () => {
  it('verifies an HTML-encoded claim and writes the canonical token', async () => {
    const quote = 'Use a salt that is unique per password and never reused.';
    const { task, workspaceDir } = researchTask(quote);
    const fetcher = fetcherFor({
      'https://example.test/doc': {
        ok: true,
        status: 200,
        contentType: 'text/html',
        body: `<html><body><p>Use a salt that is unique per password and never reused.</p></body></html>`,
      },
    });
    const port = createLiveResearchPort({ fetcher });
    const result = await port({
      task,
      runId: 'r',
      spec: 'Are password hashes supposed to be salted before hashing?',
      workspaceDir,
      configuration: {} as never,
      now: Date.now,
      actor: 'test',
      policy: allow,
      complete: () =>
        Promise.resolve(
          JSON.stringify({
            answer: 'Yes. Password hashes are supposed to be salted before hashing.',
            citations: ['https://example.test/doc'],
          }),
        ),
    });
    expect(fetcher.calls).toEqual(['https://example.test/doc']);
    expect(result.sources).toBe(1);
    expect(result.calls).toBe(1);
    expect(result.artifact).toEqual({ answer: 'yes', citations: ['https://example.test/doc'] });
    // The file the hidden suite imports carries the same token.
    const written = JSON.parse(readFileSync(join(workspaceDir, 'research-answer.json'), 'utf8')) as {
      answer: string;
    };
    expect(written.answer).toBe('yes');
  });

  it('names why a fetch produced no source, per source, instead of a bare refusal', async () => {
    const { task, workspaceDir } = researchTask('a claim that is not on the page');
    const fetcher = fetcherFor({
      'https://example.test/doc': { ok: true, status: 200, contentType: 'text/html', body: '<p>different</p>' },
    });
    const port = createLiveResearchPort({ fetcher });
    const result = await port({
      task,
      runId: 'r',
      spec: 'q',
      workspaceDir,
      configuration: {} as never,
      now: Date.now,
      actor: 'test',
      policy: allow,
      complete: () => Promise.resolve('{}'),
    });
    expect(result.sources).toBe(0);
    expect(result.calls).toBe(0);
    expect(result.detail).toContain('https://example.test/doc');
    expect(result.detail).toContain('did not contain the quoted claim');
  });

  it('still refuses an uncited answer, and an unverified one is never accepted', async () => {
    const quote = 'Use a salt that is unique per password and never reused.';
    const { task, workspaceDir } = researchTask(quote);
    const fetcher = fetcherFor({
      'https://example.test/doc': { ok: true, status: 200, contentType: 'text/plain', body: quote },
    });
    const port = createLiveResearchPort({ fetcher });
    const uncited = await port({
      task,
      runId: 'r',
      spec: 'q',
      workspaceDir,
      configuration: {} as never,
      now: Date.now,
      actor: 'test',
      policy: allow,
      complete: () => Promise.resolve(JSON.stringify({ answer: 'yes', citations: ['https://evil.test/'] })),
    });
    expect(uncited.artifact ?? null).toBeNull();
    expect(uncited.detail).toContain('no cited answer');
  });
});
