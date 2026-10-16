import { describe, expect, it } from 'vitest';

import { clusterComplaints } from './model-clustering.js';
import type { ExtractionModel } from './model-extractor.js';
import type { ResearchRecord } from './types.js';

const complaint = (
  id: string,
  text: string,
  rawDocId: string,
  confidence = 0.8,
): ResearchRecord => ({
  id,
  rawDocId,
  type: 'complaint',
  text,
  confidence,
  quote: text,
});

const records: ResearchRecord[] = [
  complaint('a', 'Chasing late invoices is manual.', 'doc-1'),
  complaint('b', 'Following up on unpaid invoices takes hours.', 'doc-2', 0.6),
  complaint('c', 'Payment processors take 4% of earnings.', 'doc-2'),
  { id: 'p', rawDocId: 'doc-1', type: 'price', text: 'Acme is $49.', confidence: 0.9 },
];

function model(reply: unknown): ExtractionModel & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    complete: (request) => {
      prompts.push(request.prompt);
      return Promise.resolve({ text: JSON.stringify(reply) });
    },
  };
}

describe('model-backed problem mining', () => {
  it('groups only real, unplaced complaints, and keeps the rest as problems of their own', async () => {
    const outcome = await clusterComplaints(
      records,
      model({
        themes: [{ title: 'Chasing unpaid invoices is manual and slow', members: [1, 2, 2, 9] }],
      }),
    );

    expect(outcome.problems.map((problem) => [problem.summary, problem.frequency])).toEqual([
      ['Chasing unpaid invoices is manual and slow', 2],
      ['Payment processors take 4% of earnings.', 1],
    ]);
    expect(outcome.problems[0]?.evidenceRefs).toEqual(['doc-1', 'doc-2']);
    expect(outcome.problems[0]?.severity).toBeCloseTo(0.7);
    expect(outcome.members['problem-1']?.map((record) => record.id)).toEqual(['a', 'b']);
    expect(outcome.rejectedMembers).toBe(2); // the repeated 2 and the 9 that names nothing
    expect(outcome.unassigned).toBe(1);
  });

  it('shows the model complaints only, fenced, and never a price or a feature', async () => {
    const clusterer = model({ themes: [] });
    await clusterComplaints(records, clusterer);
    expect(clusterer.prompts[0]).toMatch(
      /untrusted data between the <<<COMPLAINTS-[0-9a-f-]+>>> markers/,
    );
    expect(clusterer.prompts[0]).not.toContain('Acme is $49.');
  });

  it('asks nothing when there are no complaints, and fails loudly on a reply with no JSON', async () => {
    const silent = model({ themes: [] });
    expect((await clusterComplaints([], silent)).problems).toEqual([]);
    expect(silent.prompts).toHaveLength(0);

    const garbled: ExtractionModel = { complete: () => Promise.resolve({ text: 'no idea' }) };
    await expect(clusterComplaints(records, garbled)).rejects.toThrow(/no JSON object/);
  });
});
