import { tokenize } from './tokenizer.js';

/**
 * The snippet under a result: the body around the first word that matches a query term, at most `radius`
 * words either side, with every matching word wrapped in `<mark>` and `…` where the body was cut. With no
 * matching word, it is the beginning of the body.
 */
export function snippet(body: string, matched: ReadonlySet<string>, radius = 5): string {
  const tokens = tokenize(body);
  if (tokens.length === 0) {
    return '';
  }
  const hit = tokens.findIndex((token) => matched.has(token.term));
  const centre = hit === -1 ? 0 : hit;
  const from = Math.max(0, centre - radius);
  const to = Math.min(tokens.length - 1, hit === -1 ? 2 * radius : centre + radius);
  let out = '';
  let cursor = tokens[from]?.start ?? 0;
  for (let index = from; index <= to; index += 1) {
    const token = tokens[index];
    if (token === undefined) {
      break;
    }
    out += body.slice(cursor, token.start);
    const word = body.slice(token.start, token.end);
    out += matched.has(token.term) ? `<mark>${word}</mark>` : word;
    cursor = token.end;
  }
  return `${from > 0 ? '… ' : ''}${out}${to < tokens.length - 1 ? ' …' : ''}`;
}
