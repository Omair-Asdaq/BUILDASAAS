import { describe, expect, it } from 'vitest';

import type { ExtractionModel } from './model-extractor.js';
import { draftSpecification, renderSpecification } from './spec-draft.js';

const input = {
  goal: 'Find pains in small-business invoicing',
  market: 'invoicing software',
  problem: 'Invoicing is slow and manual.',
  evidence: [
    { quote: 'invoicing is slow and manual', url: 'https://forum.example/invoicing' },
    { quote: 'Chasing late payments takes hours every week.', url: 'https://reviews.example/acme' },
  ],
};

function replying(
  reply: unknown,
  finishReason: string | null = null,
): ExtractionModel & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    complete: ({ prompt }) => {
      prompts.push(prompt);
      return Promise.resolve({
        text: typeof reply === 'string' ? reply : JSON.stringify(reply),
        finishReason,
      });
    },
  };
}

describe('a specification drafted from research', () => {
  it('keeps only requirements that cite a real quote, and counts the rest', async () => {
    const model = replying({
      title: 'Quick invoices',
      users: 'freelancers',
      requirements: [
        { text: 'Create an invoice from a saved client in one step.', evidence: [1] },
        { text: 'Send automatic reminders for overdue invoices.', evidence: [2, 2] },
        { text: 'Add a crypto wallet.', evidence: [] },
        { text: 'Integrate with every bank.', evidence: [99] },
      ],
      outOfScope: ['payroll'],
    });
    const { spec, dropped } = await draftSpecification(input, model);

    expect(spec.title).toBe('Quick invoices');
    expect(spec.requirements.map((requirement) => requirement.text)).toEqual([
      'Create an invoice from a saved client in one step.',
      'Send automatic reminders for overdue invoices.',
    ]);
    expect(spec.requirements[1]?.evidence).toEqual([input.evidence[1]]);
    expect(dropped).toBe(2);
    expect(spec.outOfScope).toEqual(['payroll']);
  });

  it('fences the untrusted problem and quotes, and refuses a draft with nothing to cite', async () => {
    const model = replying({ requirements: [] });
    await draftSpecification(input, model);
    expect(model.prompts[0]).toMatch(
      /untrusted data between the <<<EVIDENCE-[0-9a-f-]+>>> markers/,
    );
    expect(model.prompts[0]).toContain('1. "invoicing is slow and manual"');
    await expect(draftSpecification({ ...input, evidence: [] }, model)).rejects.toThrow(
      /no quoted evidence/,
    );
  });

  it('names a reply that is not JSON or was cut off, rather than drafting nothing silently', async () => {
    await expect(draftSpecification(input, replying('no json here'))).rejects.toThrow(
      /no JSON object/,
    );
    await expect(
      draftSpecification(input, replying({ requirements: [] }, 'length')),
    ).rejects.toThrow(/cut off/);
  });

  it('renders every requirement with the user words and the page it rests on', () => {
    const text = renderSpecification(
      {
        title: 'Quick invoices',
        users: 'freelancers',
        problem: 'Invoicing is slow and manual.',
        requirements: [{ text: 'Create an invoice in one step.', evidence: [input.evidence[0]!] }],
        outOfScope: ['payroll'],
      },
      'research run run-1',
    );
    expect(text).toContain('# Quick invoices');
    expect(text).toContain('1. Create an invoice in one step.');
    expect(text).toContain(
      'Evidence: “invoicing is slow and manual” (https://forum.example/invoicing)',
    );
    expect(text).toContain('## Out of scope\n- payroll');
    expect(text).toContain('## Sources\n- https://forum.example/invoicing');
  });
});
