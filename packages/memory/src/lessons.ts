import { contentHash } from './lifecycle.js';
import type { KnowledgeItem } from './lifecycle.js';

/**
 * A validated engineering lesson: a statement that was **shown** to help — a failed task re-run with it
 * passed (`benchmark/src/training.ts`) — not one a model merely asserted. Only validated lessons become
 * global knowledge; an observation of a failure stays working-layer evidence until something proves it.
 */
export interface Lesson {
  id: string;
  statement: string;
  topic: string;
  tags?: readonly string[];
  /** Where the lesson came from, e.g. `benchmark-training:dev`. */
  source: string;
  /** When the validation that admitted it ran (ISO). */
  validatedAt: string;
  /** What validated it: the task it flipped, the run it came from. */
  evidence?: readonly string[];
}

/** A validated lesson as the global, independently verified knowledge item retrieval serves. */
export function lessonItem(lesson: Lesson): KnowledgeItem {
  const layer = 'global' as const;
  return {
    id: lesson.id,
    layer,
    status: 'global_knowledge',
    statement: lesson.statement,
    topic: lesson.topic,
    scope: 'reusable',
    confidence: 0.8,
    projectId: null,
    provenance: {
      source: lesson.source,
      date: lesson.validatedAt,
      verificationStatus: 'reproduced',
    },
    tags: ['lesson', ...(lesson.tags ?? [])],
    retrievalScore: 0,
    createdAt: lesson.validatedAt,
    lastVerifiedAt: lesson.validatedAt,
    supersededBy: null,
    deprecated: false,
    stale: false,
    contentHash: contentHash({ layer, topic: lesson.topic, statement: lesson.statement }),
    evidence: (lesson.evidence ?? []).map((summary) => ({
      kind: 'validation',
      summary,
      provenance: null,
      trustLabel: 'trusted' as const,
      observedAt: lesson.validatedAt,
    })),
    failure: null,
    decision: null,
  };
}

const STOP_WORDS = new Set([
  'that',
  'this',
  'with',
  'from',
  'into',
  'when',
  'what',
  'which',
  'must',
  'should',
  'have',
  'does',
  'will',
  'than',
  'then',
  'they',
  'them',
  'their',
  'there',
  'were',
  'been',
  'only',
  'also',
  'each',
  'every',
  'never',
  'always',
  'about',
  'after',
  'before',
  'over',
  'under',
  'same',
  'other',
  'your',
]);

/** The content words of a text: lower case, four letters or more, no stop words. */
export function contentWords(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []).filter(
      (word) => !STOP_WORDS.has(word),
    ),
  );
}

/**
 * How much of an item is about this task: the share of the item's content words (statement, topic,
 * tags) that the task text also uses, 0..1. A first, lexical form of adaptive context selection (#15):
 * a lesson about module formats ranks above one about deployments for a task that names a module.
 */
export function relevanceOf(
  task: string,
  item: Pick<KnowledgeItem, 'statement' | 'topic' | 'tags'>,
): number {
  const wanted = contentWords(task);
  const own = contentWords(`${item.statement} ${item.topic} ${item.tags.join(' ')}`);
  if (own.size === 0 || wanted.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const word of own) {
    if (wanted.has(word)) {
      shared += 1;
    }
  }
  return shared / own.size;
}
