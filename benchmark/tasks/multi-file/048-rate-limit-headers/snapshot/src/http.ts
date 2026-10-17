export type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

export type Headers = Readonly<Record<string, string>>;

export interface Request {
  readonly method: Method;
  readonly path: string;
  /** Lowercase names. */
  readonly headers: Headers;
  readonly body?: unknown;
}

export interface Response {
  readonly status: number;
  /** Lowercase names. */
  readonly headers: Headers;
  readonly body: unknown;
}

/** Headers with every name lowercased; a later duplicate wins. */
export function normalizeHeaders(headers: Readonly<Record<string, string>>): Headers {
  const normalized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    normalized[name.toLowerCase()] = value;
  }
  return normalized;
}

export function request(method: Method, path: string, headers: Readonly<Record<string, string>> = {}, body?: unknown): Request {
  return body === undefined
    ? { method, path, headers: normalizeHeaders(headers) }
    : { method, path, headers: normalizeHeaders(headers), body };
}

export function json(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return { status, headers: normalizeHeaders({ 'content-type': 'application/json', ...headers }), body };
}

/** A response with `headers` added (replacing any of the same name). */
export function withHeaders(response: Response, headers: Readonly<Record<string, string>>): Response {
  return { ...response, headers: { ...response.headers, ...normalizeHeaders(headers) } };
}

/** A header's value, whatever the case of `name`; `undefined` when absent. */
export function header(message: Request | Response, name: string): string | undefined {
  return message.headers[name.toLowerCase()];
}

export function errorResponse(status: number, error: string, headers: Readonly<Record<string, string>> = {}): Response {
  return json(status, { error }, headers);
}
