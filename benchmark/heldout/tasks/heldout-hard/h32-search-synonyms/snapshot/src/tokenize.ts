import { stem } from './stem.js';

/** A word of a text: its term, and where it is in the text. */
export interface Token {
  /** Lower-cased, unaccented and stemmed: what is indexed and matched. */
  term: string;
  start: number;
  end: number;
}

const WORD = /[\p{L}\p{N}]+/gu;

export const STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'by',
  'for',
  'from',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
]);

/** A word lower-cased and without accents: `Télé` is `tele`. */
export function normalize(word: string): string {
  return word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Every word of a text, where it is: stop words included, for cutting text at word boundaries. */
export function wordsOf(text: string): { word: string; start: number; end: number }[] {
  return [...text.matchAll(WORD)].map((match) => ({
    word: match[0],
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

/** The words of a text that are matched: stop words dropped, each as its term. */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const { word, start, end } of wordsOf(text)) {
    const normal = normalize(word);
    if (!STOP_WORDS.has(normal)) {
      tokens.push({ term: stem(normal), start, end });
    }
  }
  return tokens;
}

/** A single word as its term, or `null` when the text is not exactly one word that is matched. */
export function termOf(text: string): string | null {
  const tokens = tokenize(text);
  return tokens.length === 1 && wordsOf(text).length === 1 ? (tokens[0]?.term ?? null) : null;
}
