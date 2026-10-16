import { describe, expect, it } from 'vitest';

import { EXTRACTION_MAX_DOC_CHARS, extractWithModel } from './model-extractor.js';
import type { ExtractionModel } from './model-extractor.js';
import type { RawDoc } from './types.js';

const doc: RawDoc = {
  id: 'doc-1',
  sourceId: 'src-1',
  url: 'https://forum.example/thread',
  contentHash: 'h',
  content:
    'We spend two days a month on invoicing.\nIt is slow and manual.\nAcme Billing costs $49 per month.',
  fetchedAt: 1,
};

function model(reply: unknown): ExtractionModel & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    complete: (request) => {
      prompts.push(request.prompt);
      return Promise.resolve({ text: typeof reply === 'string' ? reply : JSON.stringify(reply) });
    },
  };
}

describe('model-backed extraction', () => {
  it('keeps a record only when its quote is in the document, and counts what it dropped', async () => {
    const outcome = await extractWithModel(
      doc,
      model({
        records: [
          {
            type: 'complaint',
            text: 'Invoicing takes too long.',
            quote: 'It is slow and   manual.',
            confidence: 0.9,
          },
          {
            type: 'price',
            text: 'Acme Billing is $49/month.',
            quote: 'Acme Billing costs $49 per month',
            confidence: 2,
          },
          {
            type: 'complaint',
            text: 'Users hate the UI.',
            quote: 'the UI is terrible',
            confidence: 0.8,
          },
          { type: 'opinion', text: 'x', quote: 'invoicing' },
          null,
        ],
      }),
    );

    expect(outcome.records.map((record) => record.type)).toEqual(['complaint', 'price']);
    expect(outcome.records[0]?.quote).toBe('It is slow and   manual.');
    expect(outcome.records[1]?.confidence).toBe(1);
    expect(outcome.unsupported).toBe(1);
    expect(outcome.malformed).toBe(2);
    expect(outcome.truncated).toBe(false);
  });

  it('fences the document as untrusted data and shows at most the bound', async () => {
    const long: RawDoc = {
      ...doc,
      content: `${'x'.repeat(EXTRACTION_MAX_DOC_CHARS)}TAIL-NEVER-SHOWN`,
    };
    const extractor = model({ records: [] });
    const outcome = await extractWithModel(long, extractor);

    expect(outcome.truncated).toBe(true);
    expect(extractor.prompts[0]).not.toContain('TAIL-NEVER-SHOWN');
    expect(extractor.prompts[0]).toMatch(/untrusted data between the <<<DOC-[0-9a-f-]+>>> markers/);
  });

  it('fails loudly when the model returns no JSON', async () => {
    await expect(extractWithModel(doc, model('sorry, I cannot'))).rejects.toThrow(/no JSON object/);
  });
});
