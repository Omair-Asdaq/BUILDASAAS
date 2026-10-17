// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { parseQuery } from '../snapshot/src/query.js';
import { SearchEngine } from '../snapshot/src/search.js';

function helpCentre(): SearchEngine {
  const engine = new SearchEngine();
  engine.put({
    id: 'a1',
    title: 'Reset your password',
    body: 'Open Settings, choose Security, and pick Reset password. We email a link that resets it.',
    tags: ['account', 'security'],
  });
  engine.put({
    id: 'a2',
    title: 'Password rules',
    body: 'A password needs twelve characters. Reset tokens expire after an hour.',
    tags: ['security'],
  });
  engine.put({
    id: 'a3',
    title: 'Change the email for password resets',
    body: 'Your password reset link goes to the email on file.',
    tags: ['account'],
  });
  engine.put({
    id: 'a4',
    title: 'Reset',
    body: 'Password managers fill forms for you.',
    tags: ['security'],
  });
  return engine;
}

const ids = (engine: SearchEngine, query: string): string[] => engine.search(query).results.map((result) => result.id).sort();

describe('a phrase', () => {
  it('matches its words in order, next to each other, within one field', () => {
    const engine = helpCentre();
    // a1 has it in its body; a2 has both words, apart; a3 has them the other way round; a4 has `reset` as its
    // title and `password` as the first word of its body, which is not one field.
    expect(ids(engine, '"reset password"')).toEqual(['a1']);
    expect(ids(engine, '"password reset"')).toEqual(['a3']);
  });

  it('reads its words as every query word is read', () => {
    const engine = helpCentre();
    expect(ids(engine, '"RESETTING Passwords"')).toEqual(['a1']);
    expect(ids(engine, '"password resets"')).toEqual(['a3']);
    expect(ids(engine, '"reset your password"')).toEqual(['a1']);
  });

  it('is required, as is +"…", and its words score like plain ones', () => {
    const engine = helpCentre();
    expect(ids(engine, 'tokens "password reset"')).toEqual(['a3']);
    expect(ids(engine, '+"password reset" email')).toEqual(['a3']);
    const both = engine.search('"email" password');
    expect(both.results.map((result) => result.id)).toEqual(['a3', 'a1']);
  });

  it('can be excluded, and its words alone exclude nothing', () => {
    const engine = helpCentre();
    expect(ids(engine, 'password -"reset password"')).toEqual(['a2', 'a3', 'a4']);
    expect(ids(engine, 'password -"password rules"')).toEqual(['a1', 'a3', 'a4']);
  });

  it('works with tags and pages', () => {
    const engine = helpCentre();
    expect(ids(engine, '"password" tag:security')).toEqual(['a1', 'a2', 'a4']);
    const page = engine.search('"reset" tag:security', { limit: 1 });
    expect(page.total).toBe(3);
    expect(page.results).toHaveLength(1);
  });

  it('of one word is that word, required; an empty one is ignored; an unclosed one runs to the end', () => {
    const engine = helpCentre();
    expect(ids(engine, '"tokens" password')).toEqual(['a2']);
    expect(ids(engine, '"" tokens')).toEqual(['a2']);
    expect(ids(engine, 'email "password reset')).toEqual(['a3']);
  });
});

describe('reading a query with phrases', () => {
  it('reports phrases and excluded phrases, and keeps their words out of the other lists', () => {
    expect(parseQuery('Reset "Resetting Passwords" -"sign in" +"two factor" tag:Account "solo" -word')).toEqual({
      terms: ['reset'],
      required: ['solo'],
      excluded: ['word'],
      tags: ['account'],
      phrases: [
        ['reset', 'password'],
        ['two', 'factor'],
      ],
      excludedPhrases: [['sign', 'in']],
    });
  });

  it('reads a quote that is never closed as running to the end', () => {
    expect(parseQuery('mail "reset two-factor now')).toMatchObject({
      terms: ['mail'],
      phrases: [['reset', 'two', 'factor', 'now']],
    });
  });
});

describe('snippets', () => {
  it('centre on the first occurrence of a phrase and mark it as one span', () => {
    const engine = new SearchEngine();
    engine.put({
      id: 'b1',
      title: 'Reset links',
      body: 'Reset tokens are short. Admins can reset any account. To reset passwords for a whole team, open the admin console and pick a team.',
      tags: [],
    });
    const [result] = engine.search('"reset passwords" team').results;
    // Centred on `reset` of the phrase (word 10): words 5 to 15. The lone `reset` (word 6) is not marked.
    expect(result?.snippet).toBe('… can reset any account. To <mark>reset passwords</mark> for a whole <mark>team</mark> …');
  });

  it('mark every occurrence in the snippet, and the phrase words nowhere else', () => {
    const engine = new SearchEngine();
    engine.put({
      id: 'b2',
      title: 'Tokens',
      body: 'A reset token, a reset, another reset token.',
      tags: [],
    });
    const [result] = engine.search('"reset token"').results;
    // The window is words 0 to 6; the second occurrence starts at word 6, so it is taken in whole.
    expect(result?.snippet).toBe('A <mark>reset token</mark>, a reset, another <mark>reset token</mark>');
  });

  it('never cut an occurrence at the edge', () => {
    const engine = new SearchEngine();
    engine.put({
      id: 'b3',
      title: 'Long',
      body: 'Intro words here first. Then the seven word phrase we are looking for appears and more words follow after it.',
      tags: [],
    });
    const [result] = engine.search('"the seven word phrase we are looking for"').results;
    // Centred on word 5: words 0 to 10, widened to 12 so the phrase is not cut.
    expect(result?.snippet).toBe('Intro words here first. Then <mark>the seven word phrase we are looking for</mark> …');
  });
});

describe('what already held still holds', () => {
  it('reads plain, required, excluded and tag words as before', () => {
    const engine = helpCentre();
    expect(ids(engine, 'reset +password')).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(ids(engine, 'reset -email')).toEqual(['a2', 'a4']);
    expect(ids(engine, 'tag:account')).toEqual(['a1', 'a3']);
    expect(engine.search('rules').results[0]?.snippet).toBe('A password needs twelve characters. Reset tokens expire after an hour');
  });

  it('marks plain words as before', () => {
    const [first] = helpCentre().search('emailed tokens').results;
    expect(first?.id).toBe('a2');
    expect(first?.snippet).toBe('… password needs twelve characters. Reset <mark>tokens</mark> expire after an hour');
  });
});
