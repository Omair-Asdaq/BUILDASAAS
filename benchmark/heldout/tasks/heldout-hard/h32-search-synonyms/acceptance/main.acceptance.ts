// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { createSearch } from '../snapshot/src/app.js';
import type { SearchDocument } from '../snapshot/src/documents.js';
import { SearchError } from '../snapshot/src/errors.js';

// The change under test is new API; it is reached through a loose view.
type Result = { id: string; title: string; score: number; snippet: string };
interface Synonyms {
  setSynonyms(rules: string[]): void;
  search(text: string, viewerId?: string | null, limit?: number): Result[];
  render(text: string, viewerId?: string | null): string;
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SearchError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a SearchError');
}

const doc = (id: string, title: string, body: string, extra: Partial<SearchDocument> = {}): SearchDocument => ({
  id,
  title,
  body,
  ownerId: 'shop',
  visibility: 'public',
  ...extra,
});

function setup(rules: string[]) {
  const search = createSearch();
  const loose = search as unknown as Synonyms;
  loose.setSynonyms(rules);
  const ids = (text: string, viewerId: string | null = null): string[] => loose.search(text, viewerId).map((result) => result.id);
  return { search, loose, ids };
}

/** Whether a snippet holds any markup but `<mark>` and `</mark>`. */
const foreignMarkup = (html: string): boolean => /<(?!\/?mark>)/.test(html);

describe('synonym rules', () => {
  it('find the other words of a set, whichever word is searched, stemmed as documents are', () => {
    const { search, ids } = setup(['tv, television, telly']);
    search.put(doc('a', 'Wall bracket', 'Holds a TV up to 55 inches.'));
    search.put(doc('b', 'Aerial', 'For any television, indoors.'));
    search.put(doc('c', 'Remote', 'Works with every telly.'));
    search.put(doc('d', 'Radio', 'No screen at all.'));
    expect(ids('tv').sort()).toEqual(['a', 'b', 'c']);
    expect(ids('televisions').sort()).toEqual(['a', 'b', 'c']);
    expect(ids('Télly').sort()).toEqual(['a', 'b', 'c']);
  });

  it('find one way only when written with =>', () => {
    const { search, ids } = setup(['laptop => notebook, ultrabook']);
    search.put(doc('f', 'Notebook computer', '14 inch.'));
    search.put(doc('g', 'Laptop bag', 'Padded.'));
    search.put(doc('h', 'Ultrabook stand', 'Aluminium.'));
    expect(ids('laptop')).toEqual(['g', 'f', 'h']);
    expect(ids('notebook')).toEqual(['f']);
    expect(ids('ultrabook')).toEqual(['h']);
  });

  it('that cannot be read are refused, and the rules before them stay', () => {
    const { search, loose, ids } = setup(['tv, television']);
    search.put(doc('b', 'Aerial', 'For any television.'));
    for (const rules of [[''], ['tv'], ['=> notebook'], ['laptop =>'], ['a => b => c'], ['big screen, tv']]) {
      expect(code(() => loose.setSynonyms(rules)), JSON.stringify(rules)).toBe('invalid_input');
    }
    expect(code(() => loose.setSynonyms(['laptop => notebook', 'broken =>']))).toBe('invalid_input');
    expect(ids('tv')).toEqual(['b']);
  });
});

describe('ranking with synonyms', () => {
  it('puts a document with the shopper’s own word above one with only a synonym', () => {
    const { search, ids } = setup(['tv, television']);
    search.put(doc('a', 'Wall bracket', 'Holds a tv up to 55 inches.'));
    search.put(doc('b', 'Aerial', 'For any television, indoors.'));
    expect(ids('tv')).toEqual(['a', 'b']);
    expect(ids('television')).toEqual(['b', 'a']);
  });

  it('still wants every word of the query, each by itself or a synonym', () => {
    const { search, ids } = setup(['tv, television']);
    search.put(doc('c', 'TV stand', 'Oak.'));
    search.put(doc('d', 'Television stand', 'Walnut.'));
    search.put(doc('e', 'TV remote', 'Universal.'));
    search.put(doc('f', 'Television', 'With a stand.'));
    search.put(doc('g', 'Plant stand', 'Bamboo.'));
    expect(ids('tv stand')).toEqual(['c', 'd', 'f']);
  });

  it('never shows a private document to anyone but its owner', () => {
    const { search, ids } = setup(['tv, television']);
    search.put(doc('pub', 'Aerial', 'For any tv.'));
    search.put(doc('mine', 'Television notes', 'Private.', { ownerId: 'ana', visibility: 'private' }));
    expect(ids('tv')).toEqual(['pub']);
    expect(ids('tv', 'ana')).toEqual(['pub', 'mine']);
  });
});

describe('snippets', () => {
  it('mark every matched word, a synonym’s too, and hold no markup from the document', () => {
    const { search, loose } = setup(['tv, television']);
    search.put(
      doc('a', 'Crisp 4K', 'The <b>crisp</b> 4K <i>Television</i> with a <script>alert(1)</script> slim stand, and an <img src=x onerror=alert(2)> remote.'),
    );
    const [result] = loose.search('tv stand');
    expect(result?.id).toBe('a');
    const snippet = result?.snippet ?? '';
    expect(snippet).toMatch(/<mark>television<\/mark>/i);
    expect(snippet).toMatch(/<mark>stand<\/mark>/i);
    expect(foreignMarkup(snippet)).toBe(false);
    expect(snippet).not.toMatch(/<\/?(b|i|script|img)\b/i);
    expect(snippet).not.toMatch(/<mark>crisp<\/mark>/i);
  });

  it('show the body around the first match, not all of a long one', () => {
    const { search, loose } = setup([]);
    const filler = 'Sturdy and simple, made to last for years of daily use in any room of the house. '.repeat(4);
    search.put(doc('a', 'Desk lamp', `${filler}Its arm folds flat for travel. ${filler}`));
    const [result] = loose.search('travel');
    const snippet = result?.snippet ?? '';
    expect(snippet).toMatch(/<mark>travel<\/mark>/);
    const text = snippet.replace(/<\/?mark>/g, '');
    expect(text.length).toBeLessThanOrEqual(170);
    expect(text.length).toBeGreaterThan(60);
  });

  it('are shown on the results page, still with no markup from the document', () => {
    const { search, loose } = setup(['tv, television']);
    search.put(doc('a', 'Aerial <b>Pro</b>', 'For any <i>television</i>.'));
    const html = loose.render('tv');
    expect(html).toMatch(/<mark>television<\/mark>/i);
    expect(html).toContain('Aerial &lt;b&gt;Pro&lt;/b&gt;');
    expect(html).not.toMatch(/<\/?(b|i)>/);
  });
});
