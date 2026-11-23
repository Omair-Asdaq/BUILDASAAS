import { assertSafeOutboundUrl } from '@buildasaas/model-gateway';
import type { OutboundGuard } from '@buildasaas/model-gateway';

import type { WebFetcher } from './ports.js';
import type { WebFetchResult } from './types.js';

/**
 * Phase 6 — research engineering, kept thin.
 *
 * The rules here exist because research output is an *input to a decision*, not a result: a claim
 * with no citable source, a citation nobody can still read, or two sources that disagree are all
 * states the pipeline must be able to represent without collapsing them. Nothing in this module
 * calls the network; the fetcher it offers routes through the same outbound guard the model
 * gateway uses, so an unsafe research URL is refused before a request exists.
 */

export type EvidencePolarity = 'supports' | 'refutes';

/**
 * A citation is a source and the date it was published. A url that cannot be parsed is not a
 * citation, so it can never carry an admission (see `admitFinding`).
 */
export interface Citation {
  sourceId: string;
  url: string;
  publishedAt: string;
  /**
   * What `publishedAt` is measuring. `published` is the page's own publication date; `retrieved` is
   * the time this run read the page, used only when the page declares no date (a live source read now
   * is reachable now, but its publication date is unverified). Absent means `published`.
   */
  basis?: 'published' | 'retrieved';
}

/** A claim before admission. `polarity` is what makes a contradiction representable. */
export interface Finding {
  id: string;
  statement: string;
  topic: string;
  polarity: EvidencePolarity;
  citations: readonly Citation[];
}

/**
 * Corroboration depth actually reached. Two pages on one host are one source, so only two or more
 * *hosts* count as corroboration; anything less is recorded as `single-source`, never as support.
 */
export type ValidationDepth = 'corroborated' | 'single-source';

export interface AdmittedFinding extends Finding {
  admittedAt: string;
  validation: ValidationDepth;
  /** Distinct hosts among the *fresh* citations — what the admission actually rests on. */
  freshSources: number;
  freshCitations: number;
  staleCitations: number;
  /** Citations whose url resolved to no host at all. Counted, so they never vanish silently. */
  unresolvableCitations: number;
  /** Whether the fresh citations rest on declared publication dates or on retrieval time. */
  freshnessBasis: 'published' | 'retrieved';
}

export interface AdmissionDecision {
  admitted: boolean;
  /** Every reason admission was refused. Empty when admitted. */
  reasons: string[];
  finding?: AdmittedFinding;
}

/** A citation older than this is evidence of a past state, not of the present one. */
export const DEFAULT_MAX_CITATION_AGE_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/** `www.a.example`, `a.example` and `a.example.` are one source, not three. */
function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
}

/** The host a citation resolves to, or null when the url cannot be read at all. */
export function citationHost(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host === '' ? null : normalizeHost(host);
  } catch {
    return null;
  }
}

/**
 * Fail closed on the date: an unparseable `publishedAt` is stale rather than fresh, so a record
 * with a broken timestamp cannot be the citation an admission rests on. A date in the future is
 * refused for the same reason — it cannot be evidence of the present state of anything.
 */
export function isCitationFresh(
  citation: Citation,
  now: number,
  maxAgeDays: number = DEFAULT_MAX_CITATION_AGE_DAYS,
): boolean {
  const published = Date.parse(citation.publishedAt);
  if (Number.isNaN(published)) {
    return false;
  }
  return published <= now && now - published < maxAgeDays * DAY_MS;
}

/** Distinct hosts among the citations — the multi-source check, counted rather than assumed. */
export function distinctSourceCount(citations: readonly Citation[]): number {
  const hosts = new Set<string>();
  for (const citation of citations) {
    const host = citationHost(citation.url);
    if (host !== null) {
      hosts.add(host);
    }
  }
  return hosts.size;
}

export interface AdmissionOptions {
  now: number;
  maxAgeDays?: number;
}

/**
 * Admission needs a cited source, and at least one citation that is still fresh; a claim whose
 * every citation has gone stale is refused rather than admitted on expired evidence. A stale
 * citation stays in the record and is counted — it simply cannot corroborate, so the depth is
 * measured over the fresh ones alone.
 */
export function admitFinding(finding: Finding, options: AdmissionOptions): AdmissionDecision {
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_MAX_CITATION_AGE_DAYS;
  const reasons: string[] = [];

  // Read each host once: the host decides whether a citation is resolvable, and the unresolvable
  // ones are counted rather than dropped — a citation that cites nothing is a fact about the
  // finding, not a detail to hide.
  const hosts = finding.citations.map((citation) => citationHost(citation.url));
  const resolvable = finding.citations.filter((_citation, index) => hosts[index] !== null);
  const unresolvableCitations = finding.citations.length - resolvable.length;
  if (resolvable.length === 0) {
    reasons.push('no cited source: a finding is admitted only with at least one resolvable citation');
  }
  const fresh = resolvable.filter((citation) => isCitationFresh(citation, options.now, maxAgeDays));
  if (resolvable.length > 0 && fresh.length === 0) {
    reasons.push(`every citation is stale: none is younger than ${maxAgeDays} days`);
  }
  if (reasons.length > 0) {
    return { admitted: false, reasons };
  }

  const freshSources = distinctSourceCount(fresh);
  // A retrieval-time citation is weaker evidence than a declared publication date, so the depth says
  // which one it rests on rather than presenting both as the same fact.
  const freshnessBasis = fresh.some((citation) => citation.basis === 'retrieved')
    ? 'retrieved'
    : 'published';
  return {
    admitted: true,
    reasons: [],
    finding: {
      ...finding,
      citations: resolvable,
      admittedAt: new Date(options.now).toISOString(),
      validation: freshSources >= 2 ? 'corroborated' : 'single-source',
      freshSources,
      freshCitations: fresh.length,
      staleCitations: resolvable.length - fresh.length,
      unresolvableCitations,
      freshnessBasis,
    },
  };
}

/**
 * A recorded disagreement. Both sides are named and neither is overwritten, mirroring the memory
 * lifecycle's Rule 10: the conditions under which each side holds are kept so the pair can be
 * re-read later rather than resolved away now.
 */
export interface ResearchDissent {
  topic: string;
  a: string;
  b: string;
  resolution: 'unresolved';
  conditions: { a: string; b: string };
  rationale: string;
  at: string;
}

/** Every pair of admitted findings that disagree on one topic, recorded as dissent. */
export function reconcileDissent(findings: readonly AdmittedFinding[], at: string): ResearchDissent[] {
  const dissent: ResearchDissent[] = [];
  for (let i = 0; i < findings.length; i += 1) {
    for (let j = i + 1; j < findings.length; j += 1) {
      const a = findings[i];
      const b = findings[j];
      if (a === undefined || b === undefined || a.topic !== b.topic || a.polarity === b.polarity) {
        continue;
      }
      dissent.push({
        topic: a.topic,
        a: a.id,
        b: b.id,
        resolution: 'unresolved',
        conditions: { a: `${a.id}:${a.polarity}`, b: `${b.id}:${b.polarity}` },
        rationale: 'opposite polarity on one topic: both findings are kept and neither is overwritten',
        at,
      });
    }
  }
  return dissent;
}

/**
 * The only fetcher this package offers. The guard runs **before** the delegate, so a blocked url
 * never becomes a request — the refusal is observable as the delegate not being called at all,
 * which is what the fixture tests assert.
 */
export class GuardedSourceFetcher implements WebFetcher {
  constructor(
    private readonly delegate: WebFetcher,
    private readonly guard: OutboundGuard = {},
  ) {}

  async fetch(url: string): Promise<WebFetchResult> {
    // The guard returns the parsed url it validated; passing *that* to the delegate means the
    // request can only ever go to the url the guard actually approved (normalised, not raw).
    const validated = assertSafeOutboundUrl(url, this.guard);
    return await this.delegate.fetch(validated.toString());
  }
}
