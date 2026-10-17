import { HttpError } from './errors.js';

export type Query = Record<string, string | string[]>;

function decode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    throw new HttpError(400, `'${text}' is not valid percent-encoding`);
  }
}

/** `a=1&b=2&b=3&c` is `{ a: '1', b: ['2', '3'], c: '' }`; `+` is a space, and `%XX` is decoded. */
export function parseQuery(search: string): Query {
  const query: Query = {};
  for (const pair of search.split('&')) {
    if (pair === '') {
      continue;
    }
    const equals = pair.indexOf('=');
    const key = decode(equals < 0 ? pair : pair.slice(0, equals));
    const value = equals < 0 ? '' : decode(pair.slice(equals + 1));
    const existing = query[key];
    query[key] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
  }
  return query;
}

/** The query as text, keys sorted and values encoded: `{ q: 'a b' }` is `q=a%20b`. */
export function formatQuery(query: Readonly<Record<string, string | number | readonly (string | number)[]>>): string {
  return Object.keys(query)
    .sort()
    .flatMap((key) => {
      const value = query[key];
      const values: readonly (string | number)[] = typeof value === 'object' ? value : [value];
      return values.map((item) => `${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
    })
    .join('&');
}
