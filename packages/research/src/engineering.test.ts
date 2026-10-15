import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_CITATION_AGE_DAYS,
  GuardedSourceFetcher,
  admitFinding,
  citationHost,
  distinctSourceCount,
  isCitationFresh,
  reconcileDissent,
} from './index.js';
import type { AdmittedFinding, Citation, Finding, WebFetcher, WebFetchResult } from './index.js';

/** Fixtures only: nothing here opens a socket. */
const NOW = Date.parse('2026-10-09T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

function citation(host: string, ageDays: number, path = '/'): Citation {
  return {
    sourceId: host,
    url: `https://${host}${path}`,
    publishedAt: new Date(NOW - ageDays * DAY).toISOString(),
  };
}

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'f1',
    statement: 'Teams abandon invoice tooling because export is manual',
    topic: 'invoice-export',
    polarity: 'supports',
    citations: [citation('a.example', 10)],
    ...overrides,
  };
}

function admitted(overrides: Partial<Finding> = {}): AdmittedFinding {
  const decision = admitFinding(finding(overrides), { now: NOW });
  if (!decision.finding) {
    throw new Error('fixture was not admitted');
  }
  return decision.finding;
}

const okBody: WebFetchResult = { ok: true, status: 200, contentType: 'text/html', body: '<html>fixture</html>' };

function recordingFetcher(calls: string[]): WebFetcher {
  return {
    fetch: (url) => {
      calls.push(url);
      return Promise.resolve(okBody);
    },
  };
}

describe('citation reading', () => {
  it('reads a host, and refuses to read a url it cannot parse', () => {
    expect(citationHost('https://a.example/report')).toBe('a.example');
    expect(citationHost('not a url')).toBeNull();
    expect(citationHost('')).toBeNull();
  });

  it('counts two pages on one host as one source', () => {
    const citations = [citation('a.example', 1, '/one'), citation('a.example', 2, '/two')];
    expect(distinctSourceCount(citations)).toBe(1);
  });

  it('normalises the host, so www and a bare domain are one source', () => {
    expect(citationHost('https://www.a.example/report')).toBe('a.example');
    expect(citationHost('https://A.Example./report')).toBe('a.example');
    expect(
      distinctSourceCount([citation('www.a.example', 1), citation('a.example', 2, '/two')]),
    ).toBe(1);
    expect(
      distinctSourceCount([citation('www.a.example', 1), citation('b.example', 2)]),
    ).toBe(2);
  });

  it('treats an unparseable date as stale, not fresh', () => {
    const broken: Citation = { sourceId: 'x', url: 'https://a.example', publishedAt: 'not-a-date' };
    expect(isCitationFresh(broken, NOW)).toBe(false);
    expect(isCitationFresh(citation('a.example', 1), NOW)).toBe(true);
    expect(isCitationFresh(citation('a.example', DEFAULT_MAX_CITATION_AGE_DAYS + 1), NOW)).toBe(false);
  });

  it('treats a future publication date as not-yet-fresh', () => {
    const future: Citation = {
      sourceId: 'x',
      url: 'https://a.example/report',
      publishedAt: new Date(NOW + 10 * DAY).toISOString(),
    };
    expect(isCitationFresh(future, NOW)).toBe(false);
  });
});

describe('admission', () => {
  it('refuses a finding with no citation', () => {
    const decision = admitFinding(finding({ citations: [] }), { now: NOW });
    expect(decision.admitted).toBe(false);
    expect(decision.finding).toBeUndefined();
    expect(decision.reasons.join(' ')).toContain('no cited source');
  });

  it('refuses a citation whose url cannot resolve to a source', () => {
    const broken: Citation = { sourceId: 'x', url: 'not a url', publishedAt: new Date(NOW).toISOString() };
    const decision = admitFinding(finding({ citations: [broken] }), { now: NOW });
    expect(decision.admitted).toBe(false);
    expect(decision.reasons.join(' ')).toContain('no cited source');
  });

  it('refuses a finding whose every citation is stale', () => {
    const decision = admitFinding(finding({ citations: [citation('a.example', 400)] }), { now: NOW });
    expect(decision.admitted).toBe(false);
    expect(decision.reasons.join(' ')).toContain('every citation is stale');
  });

  it('admits on a fresh citation and records the depth as single-source', () => {
    const decision = admitFinding(finding(), { now: NOW });
    expect(decision.admitted).toBe(true);
    expect(decision.reasons).toEqual([]);
    expect(decision.finding?.validation).toBe('single-source');
    expect(decision.finding?.freshSources).toBe(1);
    expect(decision.finding?.admittedAt).toBe('2026-10-09T00:00:00.000Z');
  });

  it('records corroboration only when two distinct hosts agree', () => {
    const decision = admitFinding(
      finding({ citations: [citation('a.example', 10), citation('b.example', 20)] }),
      { now: NOW },
    );
    expect(decision.finding?.validation).toBe('corroborated');
    expect(decision.finding?.freshSources).toBe(2);
  });

  it('does not corroborate with two pages on one host', () => {
    const decision = admitFinding(
      finding({ citations: [citation('a.example', 10, '/one'), citation('a.example', 20, '/two')] }),
      { now: NOW },
    );
    expect(decision.finding?.validation).toBe('single-source');
  });

  it('counts the stale citations it discarded rather than dropping them silently', () => {
    const decision = admitFinding(
      finding({ citations: [citation('a.example', 10), citation('b.example', 400)] }),
      { now: NOW },
    );
    expect(decision.finding?.freshCitations).toBe(1);
    expect(decision.finding?.staleCitations).toBe(1);
  });

  it('counts the citations it could not resolve rather than dropping them silently', () => {
    const broken: Citation = { sourceId: 'x', url: 'not a url', publishedAt: new Date(NOW).toISOString() };
    const decision = admitFinding(
      finding({ citations: [citation('a.example', 10), broken] }),
      { now: NOW },
    );
    expect(decision.admitted).toBe(true);
    expect(decision.finding?.citations).toHaveLength(1);
    expect(decision.finding?.unresolvableCitations).toBe(1);
  });

  it('does not corroborate across two spellings of the same host', () => {
    const decision = admitFinding(
      finding({ citations: [citation('www.a.example', 10), citation('a.example', 20)] }),
      { now: NOW },
    );
    expect(decision.finding?.validation).toBe('single-source');
    expect(decision.finding?.freshSources).toBe(1);
  });
});

describe('dissent', () => {
  it('records opposite polarities on one topic as unresolved dissent, naming both sides', () => {
    const a = admitted({ id: 'f-a', polarity: 'supports' });
    const b = admitted({ id: 'f-b', polarity: 'refutes' });
    const dissent = reconcileDissent([a, b], '2026-10-09T00:00:00.000Z');
    expect(dissent).toHaveLength(1);
    expect(dissent[0]).toMatchObject({ topic: 'invoice-export', a: 'f-a', b: 'f-b', resolution: 'unresolved' });
    expect(dissent[0]?.conditions).toEqual({ a: 'f-a:supports', b: 'f-b:refutes' });
  });

  it('records no dissent for agreeing findings or for different topics', () => {
    expect(reconcileDissent([admitted({ id: 'x' }), admitted({ id: 'y' })], '2026-10-09T00:00:00.000Z')).toEqual([]);
    const other = admitted({ id: 'z', topic: 'other-topic', polarity: 'refutes' });
    expect(reconcileDissent([admitted({ id: 'x' }), other], '2026-10-09T00:00:00.000Z')).toEqual([]);
  });
});

describe('the guarded source fetcher', () => {
  it('passes an allowed https url to the delegate and returns its result', async () => {
    const calls: string[] = [];
    const fetcher = new GuardedSourceFetcher(recordingFetcher(calls));
    await expect(fetcher.fetch('https://a.example/report')).resolves.toEqual(okBody);
    expect(calls).toEqual(['https://a.example/report']);
  });

  it('hands the delegate the url the guard validated, not the raw string', async () => {
    const calls: string[] = [];
    const fetcher = new GuardedSourceFetcher(recordingFetcher(calls));
    // The guard parses and normalises; the request must go to the url it approved.
    await expect(fetcher.fetch('https://a.example')).resolves.toEqual(okBody);
    expect(calls).toEqual(['https://a.example/']);
  });

  it('refuses an insecure url before the delegate is called', async () => {
    const calls: string[] = [];
    const fetcher = new GuardedSourceFetcher(recordingFetcher(calls));
    await expect(fetcher.fetch('http://a.example/report')).rejects.toThrow(/scheme/);
    expect(calls).toEqual([]);
  });

  it('refuses a private or link-local host before the delegate is called', async () => {
    const calls: string[] = [];
    const fetcher = new GuardedSourceFetcher(recordingFetcher(calls));
    await expect(fetcher.fetch('https://169.254.169.254/latest/meta-data')).rejects.toThrow(/private or link-local/);
    await expect(fetcher.fetch('https://10.0.0.5/internal')).rejects.toThrow(/private or link-local/);
    expect(calls).toEqual([]);
  });

  it('refuses credentials in the url before the delegate is called', async () => {
    const calls: string[] = [];
    const fetcher = new GuardedSourceFetcher(recordingFetcher(calls));
    await expect(fetcher.fetch('https://user:secret@a.example/report')).rejects.toThrow(/credentials/);
    expect(calls).toEqual([]);
  });

  it('honours an allowlist, and the allowlist is the only host it will reach', async () => {
    const calls: string[] = [];
    const fetcher = new GuardedSourceFetcher(recordingFetcher(calls), { allowedHosts: ['a.example'] });
    await expect(fetcher.fetch('https://b.example/report')).rejects.toThrow(/not allowlisted/);
    expect(calls).toEqual([]);
    await expect(fetcher.fetch('https://a.example/report')).resolves.toEqual(okBody);
    expect(calls).toEqual(['https://a.example/report']);
  });
});
