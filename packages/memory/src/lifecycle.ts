import { createHash } from 'node:crypto';

import type { TrustLabel } from '@buildasaas/shared-types';

/** The four memory layers (§3.1). */
export type MemoryLayer = 'working' | 'project' | 'global' | 'external';

/** Promotion stages plus the two terminal states (§3.1). */
export type KnowledgeStatus =
  | 'evidence'
  | 'project_candidate'
  | 'project_knowledge'
  | 'global_candidate'
  | 'global_knowledge'
  | 'superseded'
  | 'deprecated';

/** Scopes (Rule 5). Required on every persistent item; generalization is never implicit. */
export type KnowledgeScope =
  | 'task'
  | 'project'
  | 'stack'
  | 'environment'
  | 'workload'
  | 'reusable'
  | 'hypothetical'
  | 'deprecated';

export const KNOWLEDGE_SCOPES: readonly KnowledgeScope[] = [
  'task',
  'project',
  'stack',
  'environment',
  'workload',
  'reusable',
  'hypothetical',
  'deprecated',
];

export type VerificationStatus = 'unverified' | 'reproduced' | 'independently-verified';

export interface ExternalRef {
  url: string;
  authority: string;
  version?: string;
}

/** Provenance (Rule 6): answers "why does the builder believe this?" from the row alone. */
export interface Provenance {
  source: string;
  date: string;
  projectId?: string;
  taskId?: string;
  files?: string[];
  commits?: string[];
  tests?: string[];
  externalRef?: ExternalRef;
  verificationStatus: VerificationStatus;
}

export interface Evidence {
  kind: string;
  summary: string;
  provenance: Provenance | null;
  trustLabel: TrustLabel;
  observedAt: string;
}

export type DecisionStatus = 'proposed' | 'accepted' | 'rejected' | 'superseded';

/** A failed approach, retained so it is never retried blindly (Rule 8). */
export interface FailureRecord {
  problem: string;
  attempt: string;
  result: string;
  rootCause: string;
  conditions: string;
  alternativeThatWorked: string | null;
  evidence: Evidence[];
}

/** A project decision, kept distinguishable from general advice (Rule 9). */
export interface DecisionRecord {
  decision: string;
  context: string;
  alternatives: string[];
  reasoning: string;
  constraints: string[];
  evidence: Evidence[];
  status: DecisionStatus;
}

export interface KnowledgeItem {
  id: string;
  layer: MemoryLayer;
  status: KnowledgeStatus;
  statement: string;
  topic: string;
  scope: KnowledgeScope;
  confidence: number;
  projectId: string | null;
  provenance: Provenance;
  tags: string[];
  retrievalScore: number;
  createdAt: string;
  lastVerifiedAt: string | null;
  supersededBy: string | null;
  deprecated: boolean;
  stale: boolean;
  contentHash: string;
  evidence: Evidence[];
  failure: FailureRecord | null;
  decision: DecisionRecord | null;
}

export type ObservationKind = 'failure' | 'decision' | 'discovery' | 'benchmark' | 'routine';

export interface Observation {
  kind: ObservationKind;
  statement: string;
  topic: string;
  scope: KnowledgeScope;
  projectId?: string;
  provenance: Provenance;
  confidence?: number;
  tags?: string[];
  evidence?: Evidence[];
  lastingValueReason?: string;
  failure?: FailureRecord;
  decision?: DecisionRecord;
  at: string;
}

export const PROJECT_PROMOTION_MIN_CONFIDENCE = 0.4;
export const PERSISTABLE_KINDS: readonly ObservationKind[] = ['failure', 'decision', 'discovery', 'benchmark'];

/** Facts a promotion decision needs beyond the item itself. */
export interface PromotionSignals {
  /** How many times an independent observer confirmed this item. */
  independentObservations: number;
  /** Distinct project ids that observed this item. */
  projects: readonly string[];
  reproducible: boolean;
  authoritativeSupport: boolean;
  contradictedByAuthority: boolean;
}

export interface PromotionResult {
  promote: boolean;
  /** Where the item lands: the next stage when promotion succeeds, else the candidate stage. */
  target: KnowledgeStatus;
  reasons: string[];
}

/** Rejects a missing or unknown scope (Rule 5). */
export function assertScopeExplicit(scope: unknown): KnowledgeScope {
  if (typeof scope !== 'string' || !KNOWLEDGE_SCOPES.includes(scope as KnowledgeScope)) {
    throw new Error(`memory: a persistent item requires an explicit knowledge scope (got ${String(scope)})`);
  }
  return scope as KnowledgeScope;
}

function normalize(statement: string): string {
  return statement.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Dedupe / merge identity (Rule 12): `layer | topic | normalized(statement)`. */
export function contentKey(item: Pick<KnowledgeItem, 'layer' | 'topic' | 'statement'>): string {
  return `${item.layer} | ${item.topic} | ${normalize(item.statement)}`;
}

export function contentHash(item: Pick<KnowledgeItem, 'layer' | 'topic' | 'statement'>): string {
  return createHash('sha256').update(contentKey(item)).digest('hex');
}

/** Rule 1 — agent experience always enters at `evidence`; only the orchestrator promotes. */
export function newEvidenceItem(observation: Observation, id: string): KnowledgeItem {
  const scope = assertScopeExplicit(observation.scope);
  const evidence: Evidence[] = observation.evidence ?? [];
  // The content hash is over `layer | topic | statement`, so it must be built from the item's *real*
  // layer rather than a literal that can drift from it. It is recomputed again in `applyStatus` when a
  // promotion changes the layer, or the hash would no longer describe the stored row.
  const layer: MemoryLayer = 'working';
  const item: KnowledgeItem = {
    id,
    layer,
    status: 'evidence',
    statement: observation.statement,
    topic: observation.topic,
    scope,
    confidence: observation.confidence ?? 0.3,
    projectId: observation.projectId ?? observation.provenance.projectId ?? null,
    provenance: observation.provenance,
    tags: observation.tags ?? [],
    retrievalScore: 0,
    createdAt: observation.at,
    lastVerifiedAt: null,
    supersededBy: null,
    deprecated: false,
    stale: false,
    contentHash: contentHash({ layer, topic: observation.topic, statement: observation.statement }),
    evidence,
    failure: observation.failure ?? null,
    decision: observation.decision ?? null,
  };
  return item;
}

/** Rule 2 — working memory persists only with an explicit reason, or for a lasting kind. */
export function isWorthPersisting(observation: Observation): boolean {
  if (observation.lastingValueReason !== undefined && observation.lastingValueReason.trim() !== '') {
    return true;
  }
  return PERSISTABLE_KINDS.includes(observation.kind);
}

const TRANSIENT_NOISE: readonly RegExp[] = [
  /syntax error/i,
  /missing import/i,
  /cannot find module/i,
  /module not found/i,
  /unexpected token/i,
  /econnrefused/i,
  /etimedout/i,
  /command not found/i,
];

/** Rule 7 — noise is discarded; anything revealing a constraint, bug, flaw or risk is kept. */
export function isMeaningfulFailure(summary: string): boolean {
  return !TRANSIENT_NOISE.some((pattern) => pattern.test(summary));
}

function hasVerifiedProvenance(provenance: Provenance): boolean {
  return provenance.verificationStatus !== 'unverified';
}

/**
 * Rule 3 — project relevance. Requires a project id, provenance, a non-hypothetical scope,
 * confidence ≥ 0.40, and at least one of {evidence, verified provenance, independent observation}.
 */
export function evaluateProjectPromotion(item: KnowledgeItem, signals: PromotionSignals): PromotionResult {
  const reasons: string[] = [];
  if (item.projectId === null) {
    reasons.push('no project id');
  }
  if (item.provenance.source.trim() === '' || item.provenance.date.trim() === '') {
    reasons.push('missing provenance');
  }
  if (item.scope === 'hypothetical') {
    reasons.push('hypothetical scope is not promotable');
  }
  if (item.confidence < PROJECT_PROMOTION_MIN_CONFIDENCE) {
    reasons.push(`confidence ${item.confidence} below ${PROJECT_PROMOTION_MIN_CONFIDENCE}`);
  }
  const corroborated =
    item.evidence.length > 0 || hasVerifiedProvenance(item.provenance) ||
    (Number.isSafeInteger(signals.independentObservations) && signals.independentObservations >= 1);
  if (!corroborated) {
    reasons.push('no evidence, verified provenance or independent observation');
  }
  return reasons.length === 0
    ? { promote: true, target: 'project_knowledge', reasons: [] }
    : { promote: false, target: 'project_candidate', reasons };
}

/** Minimum evidence for the *candidate* stage: it must already be project knowledge and reusable. */
export const GLOBAL_CANDIDATE_REQUIREMENTS = {
  minIndependentObservations: 2,
  minDistinctProjects: 2,
} as const;

/**
 * Rule 4 / §7, step 1 — only `project_knowledge` with a reusable scope and a reproducible result
 * may become a `global_candidate`. A candidate is explicitly **not** global knowledge, so this
 * step never raises an approval and never returns `global_knowledge`.
 */
export function evaluateGlobalCandidate(item: KnowledgeItem, signals: PromotionSignals): PromotionResult {
  const reasons: string[] = [];
  if (item.status !== 'project_knowledge') {
    reasons.push('only project_knowledge can become a global candidate');
  }
  if (item.scope !== 'reusable') {
    reasons.push(`scope '${item.scope}' is not reusable`);
  }
  if (!signals.reproducible) {
    reasons.push('not reproducible');
  }
  return reasons.length === 0
    ? { promote: true, target: 'global_candidate', reasons: [] }
    : { promote: false, target: item.status, reasons };
}

/**
 * Rule 4 / §7, step 2 — the strict bars, and only from an existing `global_candidate`.
 * Promotion advances **one stage per call**: asking for global knowledge on a plain project item
 * leaves it promotable to a candidate but does not skip ahead.
 */
export function evaluateGlobalKnowledge(item: KnowledgeItem, signals: PromotionSignals): PromotionResult {
  const reasons: string[] = [];
  if (item.status !== 'global_candidate') {
    reasons.push('only a global_candidate can become global knowledge');
  }
  if (!signals.reproducible) {
    reasons.push('not reproducible');
  }
  if (!Number.isSafeInteger(signals.independentObservations) ||
      signals.independentObservations < GLOBAL_CANDIDATE_REQUIREMENTS.minIndependentObservations) {
    reasons.push(`fewer than ${GLOBAL_CANDIDATE_REQUIREMENTS.minIndependentObservations} independent observations`);
  }
  const distinctProjects = new Set(signals.projects.map((project) => project.trim()).filter((project) => project !== ''));
  if (distinctProjects.size < GLOBAL_CANDIDATE_REQUIREMENTS.minDistinctProjects && !signals.authoritativeSupport) {
    reasons.push('fewer than 2 distinct projects and no authoritative support');
  }
  if (signals.contradictedByAuthority) {
    reasons.push('contradicted by an authoritative source');
  }
  return reasons.length === 0
    ? { promote: true, target: 'global_knowledge', reasons: [] }
    : { promote: false, target: item.status, reasons };
}

/** Rule 6 — a one-line "why do we believe this?" derived from the row alone. */
export function why(item: KnowledgeItem): string {
  const parts = [
    `source=${item.provenance.source}`,
    `date=${item.provenance.date}`,
    `verification=${item.provenance.verificationStatus}`,
  ];
  if (item.provenance.files !== undefined && item.provenance.files.length > 0) {
    parts.push(`files=${item.provenance.files.join(',')}`);
  }
  if (item.provenance.commits !== undefined && item.provenance.commits.length > 0) {
    parts.push(`commits=${item.provenance.commits.join(',')}`);
  }
  if (item.provenance.tests !== undefined && item.provenance.tests.length > 0) {
    parts.push(`tests=${item.provenance.tests.join(',')}`);
  }
  if (item.provenance.externalRef !== undefined) {
    parts.push(`external=${item.provenance.externalRef.authority}@${item.provenance.externalRef.version ?? 'latest'}`);
  }
  return parts.join('; ');
}

export type ContradictionResolution =
  | 'refined-scope'
  | 'revised-knowledge'
  | 'competing-conditions'
  | 'unresolved';

/** The conditions under which each side of a contradiction holds. */
export interface ContradictionConditions {
  a: string;
  b: string;
}

export interface Contradiction {
  id: string;
  a: string;
  b: string;
  resolution: ContradictionResolution;
  conditions: ContradictionConditions;
  rationale: string;
  at: string;
}

export interface ReconcileInput {
  conditions: ContradictionConditions;
  rationale: string;
  at: string;
  resolution?: ContradictionResolution;
  id?: string;
}

/**
 * Rule 10 — nothing is overwritten. Both sides are preserved with the conditions under which each
 * holds, so the system can learn that two approaches are both correct under different conditions.
 */
export function reconcileContradiction(
  a: KnowledgeItem,
  b: KnowledgeItem,
  input: ReconcileInput,
): Contradiction {
  const resolution =
    input.resolution ??
    (input.conditions.a.trim() !== '' && input.conditions.b.trim() !== ''
      ? 'competing-conditions'
      : 'unresolved');
  return {
    id: input.id ?? `contradiction:${a.id}:${b.id}:${input.at}`,
    a: a.id,
    b: b.id,
    resolution,
    conditions: input.conditions,
    rationale: input.rationale,
    at: input.at,
  };
}

const SCOPE_STALENESS_DAYS: Record<KnowledgeScope, number> = {
  task: 14,
  environment: 60,
  workload: 60,
  hypothetical: 60,
  stack: 120,
  project: 365,
  reusable: 730,
  deprecated: 365,
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The horizon for a scope the table does not know. `item.scope` is typed as {@link KnowledgeScope},
 * but a value that arrived from storage or an untrusted caller can be outside it at runtime; rather
 * than return `undefined` (and make `isStale` compare against `NaN`), fall back to the shortest
 * horizon a project-scoped item ever gets — treating the unknown as stale sooner, which fails closed.
 */
const DEFAULT_STALENESS_DAYS = SCOPE_STALENESS_DAYS.task;

/** Rule 11 — scope-dependent staleness horizon in days. */
export function staleAfterDays(item: KnowledgeItem): number {
  if (item.layer === 'external') {
    return 90;
  }
  return SCOPE_STALENESS_DAYS[item.scope] ?? DEFAULT_STALENESS_DAYS;
}

/** Rule 11 — is the item older than its scope's horizon? `now` is injected (epoch ms). */
export function isStale(item: KnowledgeItem, now: number): boolean {
  const reference = item.lastVerifiedAt ?? item.createdAt;
  const ageMs = now - Date.parse(reference);
  // An unparseable date is not "fresh": `NaN >= x` is false, so a malformed timestamp would otherwise
  // sail past the staleness check. Treat it as stale (fail closed) — the age cannot be established.
  if (Number.isNaN(ageMs)) {
    return true;
  }
  return ageMs >= staleAfterDays(item) * DAY_MS;
}

/** Rule 11 — mark the older item superseded without destroying history. */
export function supersede(older: KnowledgeItem, newer: KnowledgeItem, at: string): KnowledgeItem {
  return {
    ...older,
    status: 'superseded',
    supersededBy: newer.id,
    lastVerifiedAt: older.lastVerifiedAt ?? at,
  };
}

export interface MaintenanceReport {
  items: KnowledgeItem[];
  dedupedMerged: number;
  evidenceMerged: number;
  confidenceRaised: number;
  markedStale: number;
  droppedLowValue: number;
  deprecatedRetained: number;
  /** Retrieval-log rows removed by the store during this pass (not computed by `maintain`). */
  pruned?: number;
}

const LOW_VALUE_WORKING_CONFIDENCE = 0.2;

/** Rule 12 — dedupe/merge, mark stale, drop low-value working items, keep deprecated marked. */
export function maintain(items: readonly KnowledgeItem[], now: number): MaintenanceReport {
  let droppedLowValue = 0;
  let deprecatedRetained = 0;
  const kept: KnowledgeItem[] = [];
  for (const item of items) {
    if (item.deprecated) {
      deprecatedRetained += 1;
      kept.push(item);
      continue;
    }
    if (item.layer === 'working' && item.confidence < LOW_VALUE_WORKING_CONFIDENCE && item.evidence.length === 0) {
      droppedLowValue += 1;
      continue;
    }
    kept.push(item);
  }

  const byKey = new Map<string, KnowledgeItem>();
  let dedupedMerged = 0;
  let evidenceMerged = 0;
  let confidenceRaised = 0;
  for (const item of kept) {
    const key = contentKey(item);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, item);
      continue;
    }
    dedupedMerged += 1;
    evidenceMerged += item.evidence.length;
    const mergedEvidence = mergeEvidence(existing.evidence, item.evidence);
    const raised = Math.min(1, Math.max(existing.confidence, item.confidence) + 0.1);
    if (raised > existing.confidence) {
      confidenceRaised += 1;
    }
    byKey.set(key, {
      ...existing,
      confidence: raised,
      evidence: mergedEvidence,
      retrievalScore: Math.max(existing.retrievalScore, item.retrievalScore),
      tags: [...new Set([...existing.tags, ...item.tags])],
      failure: existing.failure ?? item.failure,
      decision: existing.decision ?? item.decision,
    });
  }

  let markedStale = 0;
  const merged = [...byKey.values()].map((item) => {
    if (!item.stale && item.status !== 'superseded' && item.status !== 'deprecated' && isStale(item, now)) {
      markedStale += 1;
      return { ...item, stale: true };
    }
    return item;
  });

  return {
    items: merged,
    dedupedMerged,
    evidenceMerged,
    confidenceRaised,
    markedStale,
    droppedLowValue,
    deprecatedRetained,
  };
}

function mergeEvidence(a: readonly Evidence[], b: readonly Evidence[]): Evidence[] {
  const seen = new Set(a.map((entry) => `${entry.kind}|${entry.summary}|${entry.observedAt}`));
  const merged = [...a];
  for (const entry of b) {
    const key = `${entry.kind}|${entry.summary}|${entry.observedAt}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(entry);
    }
  }
  return merged;
}

/** §3.8 — attach a summary + source, never copy the external document. */
export interface ProjectRelevance {
  stack?: string[];
  components?: string[];
  constraints?: string[];
}

export interface ExternalPromotion {
  statement: string;
  source: string;
  topic: string;
}

export function relevantToProject(item: KnowledgeItem, relevance: ProjectRelevance): ExternalPromotion | null {
  const facets = [...(relevance.stack ?? []), ...(relevance.components ?? []), ...(relevance.constraints ?? [])];
  const haystack = `${item.topic} ${item.statement} ${item.tags.join(' ')}`.toLowerCase();
  const matches = facets.some((facet) => facet.trim() !== '' && haystack.includes(facet.toLowerCase()));
  if (!matches) {
    return null;
  }
  const source = item.provenance.externalRef?.url ?? item.provenance.source;
  return { statement: item.statement, source, topic: item.topic };
}

export interface ExternalChange {
  itemId: string;
  fromVersion: string | null;
  toVersion: string;
  affectedTopics: string[];
}

/** §3.8 — flag the changed version; the caller re-evaluates affected project items. */
export function detectExternalChange(
  item: KnowledgeItem,
  newVersion: string,
): { changed: boolean; change: ExternalChange | null } {
  const current = item.provenance.externalRef?.version ?? null;
  if (item.layer !== 'external' || current === newVersion) {
    return { changed: false, change: null };
  }
  return {
    changed: true,
    change: {
      itemId: item.id,
      fromVersion: current,
      toVersion: newVersion,
      affectedTopics: [item.topic],
    },
  };
}
