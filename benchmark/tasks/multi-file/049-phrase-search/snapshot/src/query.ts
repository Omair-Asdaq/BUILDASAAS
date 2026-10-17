import { termsOf } from './tokenizer.js';

export interface Query {
  /** Optional terms: a result has at least one. */
  readonly terms: readonly string[];
  /** `+word`: every result has it. */
  readonly required: readonly string[];
  /** `-word`: no result has it. */
  readonly excluded: readonly string[];
  /** `tag:name`: every result has the tag. */
  readonly tags: readonly string[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Reads a query. Words are separated by whitespace; a word may hold several terms (`sign-in` is `sign` and
 * `in`), and each takes the word's prefix. Terms are read as `termsOf` reads text, so they match the index.
 */
export function parseQuery(text: string): Query {
  const terms: string[] = [];
  const required: string[] = [];
  const excluded: string[] = [];
  const tags: string[] = [];
  for (const word of text.split(/\s+/)) {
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
  return { terms: unique(terms), required: unique(required), excluded: unique(excluded), tags: unique(tags) };
}

/** The terms a result is scored and highlighted by: the optional and the required ones, each once. */
export function positiveTerms(query: Query): string[] {
  return unique([...query.terms, ...query.required]);
}
