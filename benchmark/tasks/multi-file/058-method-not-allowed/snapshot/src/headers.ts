import type { Response } from './http.js';

type Headers = Readonly<Record<string, string>>;

/** The headers with lower-case names. */
export function lower(headers: Headers): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
}

/** A header of a request or a response, whatever the case of the name asked for. */
export function header(message: { readonly headers: Headers }, name: string): string | undefined {
  return message.headers[name.toLowerCase()];
}

/** The response with these headers added or replaced. */
export function withHeaders(response: Response, headers: Headers): Response {
  return { ...response, headers: { ...response.headers, ...lower(headers) } };
}

/** The items of a comma-separated header: `gzip, br` is `['gzip', 'br']`. */
export function listHeader(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}
