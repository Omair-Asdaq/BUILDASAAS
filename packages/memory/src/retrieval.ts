import type { KnowledgeItem, KnowledgeScope } from './lifecycle.js';
import { contentKey, isStale } from './lifecycle.js';
import { relevanceOf } from './lessons.js';

export type RetrievalRole = 'coding' | 'security' | 'testing' | 'research' | 'default';

export interface RetrievalProfile {
  role: RetrievalRole;
  preferredTags: string[];
  includeNegative: boolean;
  /** Whether current external sources outrank internal knowledge for this role. */
  externalOutranksInternal: boolean;
}

const PROFILES: Record<RetrievalRole, RetrievalProfile> = {
  coding: {
    role: 'coding',
    preferredTags: ['implementation', 'pattern'],
    includeNegative: true,
    externalOutranksInternal: false,
  },
  security: {
    role: 'security',
    preferredTags: ['security', 'advisory'],
    includeNegative: true,
    externalOutranksInternal: true,
  },
  testing: {
    role: 'testing',
    preferredTags: ['test', 'regression'],
    includeNegative: true,
    externalOutranksInternal: false,
  },
  research: {
    role: 'research',
    preferredTags: ['research', 'benchmark'],
    includeNegative: false,
    externalOutranksInternal: true,
  },
  default: { role: 'default', preferredTags: [], includeNegative: true, externalOutranksInternal: false },
};

export function retrievalProfile(role: RetrievalRole = 'default'): RetrievalProfile {
  return PROFILES[role];
}

export interface RetrievalRequest {
  task: string;
  /**
   * R62 — the project whose knowledge may be served. Omitted means the shared layers only: a read
   * that forgot its project is refused the other projects' rows rather than being served them.
   */
  projectId?: string;
  role?: RetrievalRole;
  stack?: string[];
  components?: string[];
  constraints?: string[];
  maxItems?: number;
  maxChars?: number;
}

/** The nine-tier priority hierarchy (§3.9). */
export type RetrievalTier = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface RetrievedItem {
  item: KnowledgeItem;
  tier: RetrievalTier;
  score: number;
}

export interface RetrievalSection {
  tier: RetrievalTier;
  title: string;
  items: RetrievedItem[];
}

export interface RetrievalContext {
  profile: RetrievalProfile;
  sections: RetrievalSection[];
  /** Minimized, ranked items after dedupe and the budget cap. */
  items: RetrievedItem[];
  negativeKnowledge: RetrievedItem[];
  omitted: number;
}

const DEFAULT_MAX_ITEMS = 12;
const DEFAULT_MAX_CHARS = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;

const SECTION_TITLES: Record<RetrievalTier, string> = {
  1: 'current task',
  2: 'project constraints',
  3: 'architecture & decisions',
  4: 'verified project knowledge',
  5: 'current security',
  6: 'verified global knowledge',
  7: 'authoritative external',
  8: 'older / weak knowledge',
  9: 'unverified hypotheses',
};

function isConstraint(item: KnowledgeItem): boolean {
  return item.tags.includes('constraint');
}

function isSecurity(item: KnowledgeItem): boolean {
  return item.tags.includes('security') || item.topic.toLowerCase().includes('security');
}

function isArchitectureOrDecision(item: KnowledgeItem): boolean {
  return item.tags.includes('architecture') || item.decision !== null;
}

function isVerified(item: KnowledgeItem): boolean {
  return item.provenance.verificationStatus !== 'unverified';
}

/**
 * §3.9 tier assignment. First matching tier wins. Staleness is computed at read time from `now`
 * (Rule 11) rather than trusting the persisted `stale` flag, which is only written by maintenance —
 * otherwise knowledge that has aged out keeps ranking as if it were fresh.
 */
export function tierOf(item: KnowledgeItem, now: number): RetrievalTier {
  if (item.scope === 'task') {
    return 1;
  }
  // An explicit project constraint (a decision) is never demoted by age.
  if (item.layer === 'project' && isConstraint(item)) {
    return 2;
  }
  // Rule 11 — staleness is checked *before* the positive tiers, or an aged item would keep
  // ranking as verified/current knowledge.
  if (item.stale || isStale(item, now)) {
    return 8;
  }
  if (item.layer === 'project' && isArchitectureOrDecision(item)) {
    return 3;
  }
  if (item.layer === 'project' && isVerified(item)) {
    return 4;
  }
  if (isSecurity(item)) {
    return 5;
  }
  if (item.layer === 'global' && isVerified(item)) {
    return 6;
  }
  if (item.layer === 'external' && item.provenance.externalRef !== undefined) {
    return 7;
  }
  if (item.confidence < 0.5) {
    return 8;
  }
  return 9;
}

/**
 * §3.9 — a project constraint shadows a global item that shares its topic
 * (global "A and B are viable" vs project "A is mandatory" → keep the constraint).
 */
export function resolveOverrides(items: readonly KnowledgeItem[]): KnowledgeItem[] {
  const constraintTopics = new Set(
    items.filter((item) => item.layer === 'project' && isConstraint(item)).map((item) => item.topic),
  );
  return items.filter((item) => !(item.layer === 'global' && constraintTopics.has(item.topic)));
}

function itemDate(item: KnowledgeItem): number {
  return Date.parse(item.lastVerifiedAt ?? item.createdAt);
}

export interface RetrievalRankingOptions {
  /**
   * Cosine similarity in [-1,1] for an item, or `undefined` when that item has no vector. The
   * lexical term is always retained: a vector-only ranker demotes an item whose exact word the task
   * names but whose embedding drifted.
   */
  cosine?: (item: KnowledgeItem) => number | undefined;
}

function scoreOf(
  item: KnowledgeItem,
  profile: RetrievalProfile,
  corpusMaxDate: number,
  now: number,
  task: string,
  ranking?: RetrievalRankingOptions,
): number {
  const tier = tierOf(item, now);
  const tierWeight = 10 - tier;
  const recency = Math.max(0, 1 - (corpusMaxDate - itemDate(item)) / (365 * DAY_MS));
  const preferred = item.tags.some((tag) => profile.preferredTags.includes(tag)) ? 0.5 : 0;
  const externality = profile.externalOutranksInternal && item.layer === 'external' ? 1 : 0;
  // Within a tier, what the task is about decides first. With vectors, the semantic signal is
  // primary but a lexical component is retained; without one, the previous lexical ranking is
  // byte-identical.
  const lexical = relevanceOf(task, item);
  const cosine = ranking?.cosine?.(item);
  const relevance =
    cosine === undefined || !Number.isFinite(cosine)
      ? 2 * lexical
      : 1.5 * ((Math.max(-1, Math.min(1, cosine)) + 1) / 2) + 0.5 * lexical;
  return tierWeight + item.confidence + recency + item.retrievalScore + preferred + externality + relevance;
}

export function buildRetrievalContext(
  request: RetrievalRequest,
  corpus: readonly KnowledgeItem[],
  now: number = Date.now(),
  ranking?: RetrievalRankingOptions,
): RetrievalContext {
  const profile = retrievalProfile(request.role ?? 'default');
  const eligible = corpus.filter(
    (item) => item.status !== 'deprecated' && item.status !== 'superseded' && !item.deprecated,
  );
  const effective = resolveOverrides(eligible);
  const corpusMaxDate = effective.reduce((max, item) => Math.max(max, itemDate(item)), 0);

  const ranked = effective
    .map((item) => ({
      item,
      tier: tierOf(item, now),
      score: scoreOf(item, profile, corpusMaxDate, now, request.task, ranking),
    }))
    .sort((a, b) => a.tier - b.tier || b.score - a.score || a.item.id.localeCompare(b.item.id));

  const negativeKnowledge = ranked.filter((entry) => entry.item.failure !== null);

  const maxItems = request.maxItems ?? DEFAULT_MAX_ITEMS;
  const maxChars = request.maxChars ?? DEFAULT_MAX_CHARS;

  const items: RetrievedItem[] = [];
  const seen = new Set<string>();
  let chars = 0;
  let omitted = 0;
  for (const entry of ranked) {
    if (entry.item.failure !== null) {
      // Negative knowledge is surfaced ONLY in its own section, never the general list. When the
      // profile excludes it (`includeNegative: false`) it is dropped here rather than leaking into
      // `items` — the asymmetry that a failure could still rank as ordinary knowledge is made explicit.
      continue;
    }
    const key = contentKey(entry.item);
    const cost = entry.item.statement.length;
    if (seen.has(key) || items.length >= maxItems || chars + cost > maxChars) {
      omitted += 1;
      continue;
    }
    seen.add(key);
    chars += cost;
    items.push(entry);
  }

  const sections: RetrievalSection[] = [];
  for (const tier of [1, 2, 3, 4, 5, 6, 7, 8, 9] as const) {
    const tierItems = items.filter((entry) => entry.tier === tier);
    if (tierItems.length > 0) {
      sections.push({ tier, title: SECTION_TITLES[tier], items: tierItems });
    }
  }

  return {
    profile,
    sections,
    items,
    negativeKnowledge: profile.includeNegative ? negativeKnowledge : [],
    omitted,
  };
}

export interface RetrievalFeedbackOutcome {
  usedItemIds: readonly string[];
  success: boolean;
}

export interface RetrievalUpdate {
  itemId: string;
  previousScore: number;
  retrievalScore: number;
  delta: number;
  /** A broad scope can be narrowed when a lesson repeatedly proves irrelevant. */
  scope?: KnowledgeScope;
}

const BROAD_SCOPES: readonly KnowledgeScope[] = ['reusable', 'stack'];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** §3.10 — weight goes up on a borne-out lesson and down on repeated irrelevance. */
export function applyRetrievalFeedback(
  records: readonly KnowledgeItem[],
  outcome: RetrievalFeedbackOutcome,
): RetrievalUpdate[] {
  const used = new Set(outcome.usedItemIds);
  return records.map((item) => {
    const isUsed = used.has(item.id);
    const delta = isUsed ? (outcome.success ? 0.1 : -0.1) : -0.02;
    const score = clamp01(item.retrievalScore + delta);
    const narrow =
      !isUsed && score <= 0.05 && BROAD_SCOPES.includes(item.scope) ? ('project' as KnowledgeScope) : undefined;
    return {
      itemId: item.id,
      previousScore: item.retrievalScore,
      retrievalScore: score,
      delta,
      ...(narrow === undefined ? {} : { scope: narrow }),
    };
  });
}
