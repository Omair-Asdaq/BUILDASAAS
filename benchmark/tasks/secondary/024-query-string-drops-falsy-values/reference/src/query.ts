// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export type QueryScalar = string | number | boolean;
export type QueryValue = QueryScalar | readonly QueryScalar[] | null | undefined;

const isList = (value: QueryValue): value is readonly QueryScalar[] => Array.isArray(value);

/** `?a=1&b=2` from a record: keys in sorted order, `null` and `undefined` left out, an array repeats its key. */
export function buildQuery(params: Readonly<Record<string, QueryValue>>): string {
  const parts: string[] = [];
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value === null || value === undefined) {
      continue;
    }
    const values: readonly QueryScalar[] = isList(value) ? value : [value];
    for (const item of values) {
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(item))}`);
    }
  }
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

/** The inverse of `buildQuery` for strings: `?a=1&a=2&b=x` gives `{ a: ['1', '2'], b: 'x' }`. */
export function parseQuery(query: string): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  const text = query.startsWith('?') ? query.slice(1) : query;
  if (text === '') {
    return result;
  }
  for (const part of text.split('&')) {
    const equals = part.indexOf('=');
    const key = decodeURIComponent(equals < 0 ? part : part.slice(0, equals));
    const value = equals < 0 ? '' : decodeURIComponent(part.slice(equals + 1));
    const existing = result[key];
    if (existing === undefined) {
      result[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[key] = [existing, value];
    }
  }
  return result;
}
