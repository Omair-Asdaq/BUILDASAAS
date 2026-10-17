import { lower } from './headers.js';
import { parseQuery, type Query } from './query.js';

export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
export type Method = (typeof METHODS)[number];

export interface Request {
  /** Upper case. */
  readonly method: string;
  readonly path: string;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly query: Readonly<Query>;
  readonly body: string;
  /** Filled in by the router from the route's pattern. */
  readonly params: Readonly<Record<string, string>>;
}

export interface Response {
  readonly status: number;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export const STATUS_TEXT: Readonly<Record<number, string>> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  406: 'Not Acceptable',
  409: 'Conflict',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export interface RequestInit {
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** A request from a method and a URL like `/users?page=2`. */
export function request(method: string, url: string, init: RequestInit = {}): Request {
  const mark = url.indexOf('?');
  return {
    method: method.toUpperCase(),
    path: mark < 0 ? url : url.slice(0, mark),
    headers: lower(init.headers ?? {}),
    query: mark < 0 ? {} : parseQuery(url.slice(mark + 1)),
    body: init.body ?? '',
    params: {},
  };
}

export function json(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return { status, headers: { 'content-type': 'application/json; charset=utf-8', ...lower(headers) }, body: JSON.stringify(body) };
}

export function text(status: number, body: string, headers: Readonly<Record<string, string>> = {}): Response {
  return { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...lower(headers) }, body };
}

/** A response without a body. */
export function empty(status = 204, headers: Readonly<Record<string, string>> = {}): Response {
  return { status, headers: lower(headers), body: '' };
}

/** 405, with the methods the path allows in `allow` and in the body. */
export function methodNotAllowed(method: string, allowed: readonly string[]): Response {
  return json(405, { error: 'method_not_allowed', method, allowed }, { allow: allowed.join(', ') });
}

/** The length of a body in UTF-8 bytes. */
export function byteLength(body: string): number {
  return new TextEncoder().encode(body).length;
}

/** The response as sent: `content-length` set from the body. */
export function finalize(response: Response): Response {
  return { ...response, headers: { ...response.headers, 'content-length': String(byteLength(response.body)) } };
}

/** A finalized response with its body left off, as a HEAD request is answered: its `content-length` stays. */
export function withoutBody(response: Response): Response {
  return { ...response, body: '' };
}

/** `HTTP/1.1 200 OK`, the headers sorted, a blank line and the body: for logs and tests. */
export function serialize(response: Response): string {
  const status = `HTTP/1.1 ${String(response.status)} ${STATUS_TEXT[response.status] ?? ''}`.trimEnd();
  const headers = Object.keys(response.headers)
    .sort()
    .map((name) => `${name}: ${response.headers[name]}`);
  return [status, ...headers, '', response.body].join('\r\n');
}
