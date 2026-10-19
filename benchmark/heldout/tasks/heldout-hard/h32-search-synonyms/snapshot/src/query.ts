import { tokenize } from './tokenize.js';

/** A query: the terms a result must have, and the terms it must not. */
export interface ParsedQuery {
  include: string[];
  exclude: string[];
}

/** A shopper's query as terms: each word to find, and each `-word` to leave out. Terms appear once each. */
export function parseQuery(text: string): ParsedQuery {
  const include = new Set<string>();
  const exclude = new Set<string>();
  for (const part of text.split(/\s+/)) {
    const excluded = part.startsWith('-');
    for (const token of tokenize(excluded ? part.slice(1) : part)) {
      (excluded ? exclude : include).add(token.term);
    }
  }
  for (const term of exclude) {
    include.delete(term);
  }
  return { include: [...include], exclude: [...exclude] };
}
