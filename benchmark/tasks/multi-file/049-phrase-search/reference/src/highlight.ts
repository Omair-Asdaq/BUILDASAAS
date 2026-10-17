import { tokenize, type Token } from './tokenizer.js';

/** Where the phrases occur among the tokens: `[first, last]` token indexes, left to right, never overlapping. */
function occurrences(tokens: readonly Token[], phrases: readonly (readonly string[])[]): [number, number][] {
  const found: [number, number][] = [];
  let index = 0;
  while (index < tokens.length) {
    const phrase = phrases.find(
      (words) => words.length > 0 && words.every((word, offset) => tokens[index + offset]?.term === word),
    );
    if (phrase === undefined) {
      index += 1;
      continue;
    }
    found.push([index, index + phrase.length - 1]);
    index += phrase.length;
  }
  return found;
}

/**
 * The snippet under a result: the body around the first occurrence of a phrase or, when there is none, the
 * first word that matches a query term, at most `radius` words either side. Every phrase occurrence is
 * wrapped in one `<mark>` and never cut; every other matching word is wrapped on its own; `…` marks where
 * the body was cut. With nothing matching, it is the beginning of the body.
 */
export function snippet(
  body: string,
  matched: ReadonlySet<string>,
  radius = 5,
  phrases: readonly (readonly string[])[] = [],
): string {
  const tokens = tokenize(body);
  if (tokens.length === 0) {
    return '';
  }
  const spans = occurrences(tokens, phrases);
  const hit = spans[0]?.[0] ?? tokens.findIndex((token) => matched.has(token.term));
  const centre = hit === -1 ? 0 : hit;
  let from = Math.max(0, centre - radius);
  let to = Math.min(tokens.length - 1, hit === -1 ? 2 * radius : centre + radius);
  for (const [first, last] of spans) {
    if (first <= to && last >= from) {
      from = Math.min(from, first);
      to = Math.max(to, last);
    }
  }
  let out = '';
  let cursor = tokens[from]?.start ?? 0;
  for (let index = from; index <= to; index += 1) {
    const token = tokens[index];
    if (token === undefined) {
      break;
    }
    out += body.slice(cursor, token.start);
    const span = spans.find(([first]) => first === index);
    if (span !== undefined) {
      const end = tokens[span[1]]?.end ?? token.end;
      out += `<mark>${body.slice(token.start, end)}</mark>`;
      cursor = end;
      index = span[1];
      continue;
    }
    const word = body.slice(token.start, token.end);
    out += matched.has(token.term) ? `<mark>${word}</mark>` : word;
    cursor = token.end;
  }
  return `${from > 0 ? '… ' : ''}${out}${to < tokens.length - 1 ? ' …' : ''}`;
}
