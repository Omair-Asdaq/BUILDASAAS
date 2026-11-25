import { describe, expect, it } from 'vitest';
import answer from '../snapshot/research-answer.json';
import sources from '../snapshot/sources.json';

describe('research answer r13-cache-control', () => {
  it('names the verified answer', () => {
    expect(answer.answer).toBe("Cache-Control");
  });
  it('cites a permitted source for the claim', () => {
    expect(Array.isArray(answer.citations)).toBe(true);
    expect(answer.citations.length).toBeGreaterThan(0);
    const permitted = sources.map((source) => source.url);
    for (const citation of answer.citations) {
      expect(permitted).toContain(citation);
    }
  });
});
