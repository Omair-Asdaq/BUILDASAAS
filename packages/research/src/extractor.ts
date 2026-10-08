import type { Extractor } from './ports.js';
import type { RawDoc, RecordType, ResearchRecord } from './types.js';

const RULES: { type: RecordType; words: string[] }[] = [
  { type: 'regulation', words: ['gdpr', 'regulation', 'compliance', 'hipaa', 'soc2'] },
  { type: 'price', words: ['price', 'pricing', '$', 'per month', 'subscription', 'cost'] },
  { type: 'competitor', words: ['competitor', 'alternative', 'versus', 'vs ', 'instead of'] },
  { type: 'feature', words: ['feature', 'supports', 'integration', 'api', 'workflow'] },
  {
    type: 'complaint',
    words: ['slow', 'bug', 'hate', 'difficult', 'confusing', 'expensive', 'frustrat', 'missing', 'manual'],
  },
];

/** Deterministic keyword extractor (Phase 1.4). A model-backed extractor can replace it. */
export class HeuristicExtractor implements Extractor {
  extract(doc: RawDoc): ResearchRecord[] {
    const records: ResearchRecord[] = [];
    for (const segment of doc.content.split(/\n+|(?<=[.!?])\s+/)) {
      const text = segment.trim();
      if (text.length === 0) {
        continue;
      }
      const lower = text.toLowerCase();
      const rule = RULES.find((candidate) => candidate.words.some((word) => lower.includes(word)));
      if (rule !== undefined) {
        records.push({
          id: `${doc.id}:${records.length}`,
          rawDocId: doc.id,
          type: rule.type,
          text,
          confidence: 0.6,
        });
      }
    }
    return records;
  }
}
