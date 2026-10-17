import { termsOf } from './tokenizer.js';

export interface Query {
  /** Optional terms: a result has at least one. */
  readonly terms: readonly string[];
  /** `+word`, and a one-word phrase: every result has it. */
  readonly required: readonly string[];
  /** `-word`: no result has it. */
  readonly excluded: readonly string[];
  /** `tag:name`: every result has the tag. */
  readonly tags: readonly string[];
  /** `"…"` and `+"…"`: every result has each phrase, its words in order within one field. */
  readonly phrases: readonly (readonly string[])[];
  /** `-"…"`: no result has any of these phrases. */
  readonly excludedPhrases: readonly (readonly string[])[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/** The query split into quoted phrases (with the sign before the quote) and the plain text between them. */
function splitPhrases(text: string): { plain: string; phrases: { sign: '' | '+' | '-'; text: string }[] } {
  const phrases: { sign: '' | '+' | '-'; text: string }[] = [];
  let plain = '';
  let index = 0;
  while (index < text.length) {
    const quote = text.indexOf('"', index);
    if (quote === -1) {
      plain += text.slice(index);
      break;
    }
    let before = text.slice(index, quote);
    let sign: '' | '+' | '-' = '';
    const last = before.at(-1);
    if ((last === '+' || last === '-') && (before.length === 1 || /\s/.test(before.at(-2) ?? ' '))) {
      sign = last;
      before = before.slice(0, -1);
    }
    plain += `${before} `;
    const close = text.indexOf('"', quote + 1);
    phrases.push({ sign, text: text.slice(quote + 1, close === -1 ? text.length : close) });
    index = close === -1 ? text.length : close + 1;
  }
  return { plain, phrases };
}

/**
 * Reads a query. Quoted text is a phrase. Outside quotes, words are separated by whitespace; a word may hold
 * several terms (`sign-in` is `sign` and `in`), and each takes the word's prefix. Terms are read as
 * `termsOf` reads text, so they match the index.
 */
export function parseQuery(text: string): Query {
  const terms: string[] = [];
  const required: string[] = [];
  const excluded: string[] = [];
  const tags: string[] = [];
  const phrases: string[][] = [];
  const excludedPhrases: string[][] = [];
  const split = splitPhrases(text);
  for (const phrase of split.phrases) {
    const words = termsOf(phrase.text);
    if (words.length === 0) {
      continue;
    }
    if (phrase.sign === '-') {
      excludedPhrases.push(words);
    } else if (words.length === 1) {
      required.push(...words);
    } else {
      phrases.push(words);
    }
  }
  for (const word of split.plain.split(/\s+/)) {
    if (word === '') {
      continue;
    }
    if (word.toLowerCase().startsWith('tag:')) {
      const tag = word.slice(4).trim().toLowerCase();
      if (tag !== '') {
        tags.push(tag);
      }
      continue;
    }
    const prefix = word[0];
    const rest = prefix === '+' || prefix === '-' ? word.slice(1) : word;
    const target = prefix === '+' ? required : prefix === '-' ? excluded : terms;
    target.push(...termsOf(rest));
  }
  return {
    terms: unique(terms),
    required: unique(required),
    excluded: unique(excluded),
    tags: unique(tags),
    phrases,
    excludedPhrases,
  };
}

/**
 * The terms a result is scored by: the optional and the required ones, and the words of its phrases, each
 * once.
 */
export function positiveTerms(query: Query): string[] {
  return unique([...query.terms, ...query.required, ...query.phrases.flat()]);
}

/** The terms marked wherever they occur in a snippet: the optional and the required ones, each once. */
export function markedTerms(query: Query): string[] {
  return unique([...query.terms, ...query.required]);
}
