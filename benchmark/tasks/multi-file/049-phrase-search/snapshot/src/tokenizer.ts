import { stem } from './stemmer.js';

export interface Token {
  /** The word as it is matched: lowercased and stemmed. */
  readonly term: string;
  /** Its index among the words of the text, from 0. */
  readonly position: number;
  /** Where it is in the text: `text.slice(start, end)` is the word as written. */
  readonly start: number;
  readonly end: number;
}

const WORD = /[\p{L}\p{N}]+/gu;

export function normalizeWord(word: string): string {
  return stem(word.toLowerCase());
}

/** Every word of the text, in order. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let position = 0;
  for (const match of text.matchAll(WORD)) {
    const start = match.index ?? 0;
    tokens.push({ term: normalizeWord(match[0]), position, start, end: start + match[0].length });
    position += 1;
  }
  return tokens;
}

/** The terms of a text, as they are matched. */
export function termsOf(text: string): string[] {
  return tokenize(text).map((token) => token.term);
}
