import { describe, expect, it } from 'vitest';

import { createSearch } from './app.js';
import type { SearchDocument } from './documents.js';
import { SearchError } from './errors.js';
import { escapeHtml } from './html.js';
import { parseQuery } from './query.js';
import { rarity } from './ranking.js';
import { stem } from './stem.js';
import { normalize, termOf, tokenize } from './tokenize.js';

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

describe('words', () => {
  it('are lower-cased, unaccented and stemmed, common words dropped', () => {
    expect(stem('batteries')).toBe('battery');
    expect(stem('chargers')).toBe('charger');
    expect(stem('boxes')).toBe('box');
    expect(stem('glass')).toBe('glass');
    expect(normalize('Télé')).toBe('tele');
    expect(tokenize('The Batteries, for a Phone')).toEqual([
      { term: 'battery', start: 4, end: 13 },
      { term: 'phone', start: 21, end: 26 },
    ]);
    expect(termOf('Chargers')).toBe('charger');
    expect(termOf('two words')).toBeNull();
    expect(termOf('the')).toBeNull();
  });

  it('make a query of what to find and what to leave out', () => {
    expect(parseQuery('USB chargers -wireless')).toEqual({ include: ['usb', 'charger'], exclude: ['wireless'] });
    expect(parseQuery('the and')).toEqual({ include: [], exclude: [] });
  });
});

describe('searching', () => {
  it('finds what has every word of the query, ranked by title and body matches and rarity', () => {
    const search = createSearch();
    search.put(doc('a', 'USB charger', 'Charges any phone.'));
    search.put(doc('b', 'Phone case', 'Fits most phones, and a USB charger cable.'));
    search.put(doc('c', 'Wireless charger', 'No cable needed.'));
    expect(search.search('usb charger').map((result) => result.id)).toEqual(['a', 'b']);
    expect(search.search('charger').map((result) => result.id)).toEqual(['a', 'c', 'b']);
    expect(search.search('charger -wireless').map((result) => result.id)).toEqual(['a', 'b']);
    expect(search.search('the')).toEqual([]);
    expect(rarity(1, 3)).toBeCloseTo(Math.log(4), 12);
  });

  it('orders a tie by title, then by id', () => {
    const search = createSearch();
    search.put(doc('z', 'Bravo cable', 'cable'));
    search.put(doc('y', 'Alpha cable', 'cable'));
    search.put(doc('x', 'Alpha cable', 'cable'));
    expect(search.search('cable').map((result) => result.id)).toEqual(['x', 'y', 'z']);
  });

  it('finds a private document for its owner only', () => {
    const search = createSearch();
    search.put(doc('pub', 'Returns policy', 'How to return a product.'));
    search.put(doc('mine', 'Draft returns policy', 'Not ready.', { ownerId: 'ana', visibility: 'private' }));
    expect(search.search('returns').map((result) => result.id)).toEqual(['pub']);
    expect(search.search('returns', 'ana').map((result) => result.id)).toEqual(['pub', 'mine']);
    expect(search.engine.count('returns', 'bob')).toBe(1);
  });

  it('forgets a removed document, and follows a changed one', () => {
    const search = createSearch();
    search.put(doc('a', 'Lamp', 'A desk lamp.'));
    search.engine.remove('a');
    expect(search.search('lamp')).toEqual([]);
    search.put(doc('b', 'Lamp', 'A desk lamp.'));
    search.put(doc('b', 'Light', 'A desk light.'));
    expect(search.search('lamp')).toEqual([]);
    expect(search.search('light').map((result) => result.id)).toEqual(['b']);
    expect(code(() => search.engine.remove('a'))).toBe('not_found');
  });

  it('keeps to a limit', () => {
    const search = createSearch();
    for (const id of ['a', 'b', 'c', 'd']) {
      search.put(doc(id, `Cable ${id}`, 'cable'));
    }
    expect(search.search('cable', null, 2)).toHaveLength(2);
    expect(search.engine.count('cable', null)).toBe(4);
  });

  it('refuses a document it cannot keep', () => {
    const search = createSearch();
    expect(code(() => search.put(doc('Bad Id', 'Lamp', '')))).toBe('invalid_input');
    expect(code(() => search.put(doc('a', ' ', '')))).toBe('invalid_input');
    expect(code(() => search.store.get('a'))).toBe('not_found');
  });
});

describe('the results page', () => {
  it('escapes everything that comes from a document', () => {
    expect(escapeHtml(`<b>"Tom's" & co</b>`)).toBe('&lt;b&gt;&quot;Tom&#39;s&quot; &amp; co&lt;/b&gt;');
    const search = createSearch();
    search.put(doc('a', '<script>alert(1)</script> Lamp', 'A lamp.'));
    const html = search.render('lamp');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Lamp');
    expect(html).not.toContain('<script>');
    expect(search.render('nothing')).toBe('<p class="empty">No results.</p>');
  });
});
describe('helping the searcher', () => {
  it('suggests the closest word a readable document has, and never one from a private document', () => {
    const search = createSearch();
    search.put(doc('a', 'Headphones', 'Wireless, with a long battery life.'));
    search.put(doc('b', 'Secret roadmap', 'Hovercraft launch.', { ownerId: 'ana', visibility: 'private' }));
    expect(search.suggest('wireles headphnes')).toBe('wireless headphone');
    expect(search.suggest('headphones')).toBeNull();
    expect(search.suggest('hovercraf')).toBeNull();
    expect(search.suggest('hovercraf', 'ana')).toBe('hovercraft');
    expect(search.suggest('xylophone')).toBeNull();
  });

  it('completes titles from readable documents, shortest first', () => {
    const search = createSearch();
    search.put(doc('a', 'USB charger', ''));
    search.put(doc('b', 'USB cable', ''));
    search.put(doc('c', 'USB hub, private', '', { ownerId: 'ana', visibility: 'private' }));
    expect(search.complete('us')).toEqual(['USB cable', 'USB charger']);
    expect(search.complete('usb h', 'ana')).toEqual(['USB hub, private']);
    expect(search.complete('u')).toEqual([]);
  });

  it('logs searches without who made them, and what found nothing', () => {
    const search = createSearch();
    search.put(doc('a', 'Lamp', 'A desk lamp.'));
    search.search('Lamp', 'ana');
    search.search('lamp');
    search.search('  sofa ');
    expect(search.log.top()).toEqual([
      { text: 'lamp', times: 2 },
      { text: 'sofa', times: 1 },
    ]);
    expect(search.log.unanswered()).toEqual(['sofa']);
    expect(JSON.stringify(search.log.top())).not.toContain('ana');
  });

  it('builds the index again from the stored documents', () => {
    const search = createSearch();
    search.put(doc('a', 'Lamp', 'A desk lamp.'));
    search.put(doc('b', 'Sofa', 'Grey sofa.'));
    search.index.remove('a');
    search.index.add(doc('gone', 'Ghost', 'Not stored.'));
    expect(search.search('lamp')).toEqual([]);
    expect(search.reindex()).toEqual({ documents: 2, terms: 4 });
    expect(search.search('lamp').map((result) => result.id)).toEqual(['a']);
    expect(search.search('ghost')).toEqual([]);
  });
});
